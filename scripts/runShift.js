import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

function formatRunStamp(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}-${ss}`;
}

async function fileExists(p) {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function readJsonIfExists(p, fallback) {
  try {
    const raw = await fs.readFile(p, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function computeHasUnprocessed({ workspaceRoot, issues, progress }) {
  const processed = progress?.processed ?? {};
  const processedIds = new Set(Object.keys(processed));
  const issueIds = Array.isArray(issues) ? issues.map((x) => x.id) : [];
  return issueIds.some((id) => !processedIds.has(id));
}

async function runOnce({ workspaceRoot, deadlineTs }) {
  const childEnv = {
    ...process.env,
    AUTO_APPROVE: 'true',
    CI: 'true',
    SHIFT_DEADLINE_TS: String(deadlineTs)
  };

  const child = spawn(process.execPath, ['src/cli.js'], {
    cwd: workspaceRoot,
    env: childEnv,
    shell: false,
    stdio: 'inherit',
    windowsHide: true
  });

  const exitCode = await new Promise((resolve) => {
    child.on('close', (code) => resolve(code ?? 1));
  });

  return { exitCode, stdout: '', stderr: '' };
}

async function main() {
  const workspaceRoot = process.cwd();
  const runsDir = path.join(workspaceRoot, 'runs');
  await fs.mkdir(runsDir, { recursive: true });

  const maxHours = Number(process.env.MAX_RUN_HOURS ?? 6);
  const maxMs = maxHours * 60 * 60 * 1000;
  const deadlineTs = Date.now() + maxMs;
  const shiftId = crypto.randomBytes(8).toString('hex');

  const shiftStamp = formatRunStamp(new Date());
  const shiftLogPath = path.join(runsDir, `shift-${shiftStamp}-${shiftId}.log`);

  async function log(line) {
    await fs.appendFile(shiftLogPath, `${new Date().toISOString()} ${line}\n`, 'utf8');
  }

  const singlePass = String(process.env.SINGLE_PASS ?? 'false').toLowerCase() === 'true';

  if (singlePass) {
    await log(`SINGLE_PASS=true: running once (deadline ${new Date(deadlineTs).toISOString()}).`);
    const res = await runOnce({ workspaceRoot, deadlineTs });
    await log(`Child exitCode=${res.exitCode}`);
    process.exitCode = res.exitCode === 0 ? 0 : 1;
    return;
  }

  while (Date.now() < deadlineTs) {
    await log(`Spawning child (timeLeftMs=${deadlineTs - Date.now()}).`);
    const res = await runOnce({ workspaceRoot, deadlineTs });
    await log(`Child finished exitCode=${res.exitCode}`);

    if (Date.now() >= deadlineTs) break;

    // If the child crashed, respawn after a short cooldown.
    if (res.exitCode !== 0) {
      await log('Non-zero exit; waiting 10s then respawning.');
      await sleepMs(10_000);
      continue;
    }

    // Normal exit: decide whether more work remains using progress+issues.
    const progressPath = path.join(runsDir, 'progress.json');
    const issuesPath = path.join(workspaceRoot, 'issues.json');

    const issues = (await readJsonIfExists(issuesPath, [])) ?? [];
    const progress = (await readJsonIfExists(progressPath, {})) ?? {};

    const hasUnprocessed = await computeHasUnprocessed({ workspaceRoot, issues, progress });

    if (hasUnprocessed && Date.now() < deadlineTs) {
      await log('Batch completed but unprocessed issues remain; waiting 10s then respawning.');
      await sleepMs(10_000);
      continue;
    }

    await log('No unprocessed issues remain, or deadline is near; shift ending.');
    break;
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('runShift failed:', err);
  process.exitCode = 1;
});
