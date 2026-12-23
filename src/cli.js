import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';

import { runTeam } from './workflow/runTeam.js';
import { parseMorningReportStats, writeMorningReport } from './workflow/morningReport.js';
import { loadTeamConfig } from './config/loadTeamConfig.js';

dotenv.config();

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeHasUnprocessed({ issues, progress }) {
  const processed = progress?.processed ?? {};
  const processedIds = new Set(Object.keys(processed));
  const issueIds = Array.isArray(issues) ? issues.map((x) => x.id) : [];
  return issueIds.some((id) => !processedIds.has(id));
}

async function safeReadJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function findLatestRunLogPath(runsDir) {
  try {
    const entries = await fs.readdir(runsDir, { withFileTypes: true });
    const logs = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!e.name.startsWith('run-') || !e.name.endsWith('.log')) continue;
      const full = path.join(runsDir, e.name);
      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      logs.push({ full, mtimeMs: stat.mtimeMs ?? 0 });
    }

    logs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return logs[0]?.full ?? null;
  } catch {
    return null;
  }
}

async function generateMorningReport(workspaceRoot) {
  const runsDir = path.join(workspaceRoot, 'runs');
  const morningReportPath = path.join(workspaceRoot, 'MORNING_REPORT.md');

  let teamName = 'Tech Debt Night Crew';
  try {
    const teamCfg = await loadTeamConfig();
    if (teamCfg?.teamName) teamName = teamCfg.teamName;
  } catch {
    // ignore
  }

  const logPath = await findLatestRunLogPath(runsDir);
  if (!logPath) {
    await fs.writeFile(
      morningReportPath,
      `# MORNING_REPORT - ${teamName}\n\n_No run log found yet (no actions were recorded)._.\n`,
      'utf8'
    );
    return;
  }

  const stats = await parseMorningReportStats({ logPath });
  await writeMorningReport({ morningReportPath, stats, teamName });
}

async function main() {
  const singlePass = String(process.env.SINGLE_PASS ?? 'false').toLowerCase() === 'true';

  const MAX_RUN_HOURS = Number(process.env.MAX_RUN_HOURS ?? 7);
  const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 300_000);

  const workspaceRoot = process.cwd();
  const runsDir = path.join(workspaceRoot, 'runs');
  await fs.mkdir(runsDir, { recursive: true });

  let deadlineTs = Number(process.env.SHIFT_DEADLINE_TS ?? 0);
  if (!Number.isFinite(deadlineTs) || deadlineTs <= 0) {
    const maxMs = MAX_RUN_HOURS * 60 * 60 * 1000;
    deadlineTs = Date.now() + maxMs;
  }

  if (singlePass) {
    await runTeam();
    return;
  }

  while (Date.now() < deadlineTs) {
    await runTeam();

    const issuesPath = path.join(workspaceRoot, 'issues.json');
    const progressPath = path.join(runsDir, 'progress.json');

    const issues = (await safeReadJson(issuesPath, [])) ?? [];
    const progress = (await safeReadJson(progressPath, {})) ?? {};

    const hasUnprocessed = computeHasUnprocessed({ issues, progress });

    if (hasUnprocessed) {
      // Continue running immediately until this batch completes or the deadline is reached.
      continue;
    }

    // All issues are processed: poll for new issues while staying inside the shift window.
    while (Date.now() < deadlineTs) {
      console.log(`SHIFT_POLL_HEARTBEAT timeLeftMs=${deadlineTs - Date.now()}`);
      await sleepMs(POLL_INTERVAL_MS);

      const issues2 = (await safeReadJson(issuesPath, [])) ?? [];
      const progress2 = (await safeReadJson(progressPath, {})) ?? {};
      const anyLeft = computeHasUnprocessed({ issues: issues2, progress: progress2 });

      if (anyLeft) break;
    }
  }

  await generateMorningReport(workspaceRoot);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal error while running Tech Debt Night Crew:', err);
  process.exitCode = 1;
});
