import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

const PORT = 4040;
const HOST = '127.0.0.1';

const cwd = process.cwd();
const runsDir = path.join(cwd, 'runs');
const workspaceRoot = cwd;
const issuesPath = path.join(workspaceRoot, 'issues.json');
const progressPath = path.join(runsDir, 'progress.json');
const targetRepoDir = path.join(workspaceRoot, 'target-repo');

function stripBom(raw) {
  if (!raw) return raw;
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

async function fileExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function safeReadJson(filePath, fallback) {
  try {
    const raw = stripBom(await fs.readFile(filePath, 'utf8'));
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function parseJsonLines(content) {
  const lines = String(content ?? '').split(/\r?\n/).filter(Boolean);
  const events = [];
  for (const line of lines) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // ignore malformed lines
    }
  }
  return events;
}

async function readLatestRunLog() {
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
      logs.push({ name: e.name, full, mtimeMs: stat.mtimeMs ?? 0 });
    }

    if (logs.length === 0) {
      return { fileName: null, events: [], lastJsonEvents: [] };
    }

    logs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const latest = logs[0];

    const content = await fs.readFile(latest.full, 'utf8');
    const events = parseJsonLines(content);
    const lastJsonEvents = events.slice(-35);

    const firstAt = events[0]?.at ?? null;
    const lastAt = events[events.length - 1]?.at ?? null;

    return { fileName: latest.name, events, lastJsonEvents, firstAt, lastAt };
  } catch {
    return { fileName: null, events: [], lastJsonEvents: [], firstAt: null, lastAt: null };
  }
}

async function getLatestShiftDurationSec() {
  try {
    const entries = await fs.readdir(runsDir, { withFileTypes: true });
    const shifts = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!e.name.startsWith('shift-') || !e.name.endsWith('.log')) continue;
      const full = path.join(runsDir, e.name);
      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      shifts.push({ name: e.name, full, mtimeMs: stat.mtimeMs ?? 0 });
    }
    if (shifts.length === 0) return null;
    shifts.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const latest = shifts[0];

    const raw = await fs.readFile(latest.full, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return null;

    const firstIso = lines[0].split(' ')[0];
    const lastIso = lines[lines.length - 1].split(' ')[0];
    const first = Date.parse(firstIso);
    const last = Date.parse(lastIso);
    if (!Number.isFinite(first) || !Number.isFinite(last)) return null;

    const durationSec = Math.max(0, (last - first) / 1000);
    return { fileName: latest.name, durationSec };
  } catch {
    return null;
  }
}

function computeDurations(events) {
  const atMs = (e) => {
    const t = e?.at ? Date.parse(e.at) : NaN;
    return Number.isFinite(t) ? t : null;
  };

  const triageStarted = events.find((e) => e?.event === 'TRIAGE_STARTED');
  const triageEnded =
    [...events]
      .reverse()
      .find((e) =>
        ['TRIAGE_COMPLETED', 'TRIAGE_SKIPPED_AFTER_RETRIES', 'TRIAGE_SKIPPED_ALREADY_COMPLETED'].includes(e?.event)
      ) ?? null;

  const triageStartMs = atMs(triageStarted);
  const triageEndMs = atMs(triageEnded);
  const triageSec = triageStartMs != null && triageEndMs != null ? Math.max(0, (triageEndMs - triageStartMs) / 1000) : null;

  const inFlight = new Map();
  const issueStepDurationsSec = [];

  for (const e of events) {
    if (e?.event === 'ISSUE_STEP_STARTED' && e?.issueId) {
      const t = atMs(e);
      if (t != null) inFlight.set(e.issueId, t);
    }

    if ((e?.event === 'ISSUE_FIXED' || e?.event === 'ISSUE_SKIPPED') && e?.issueId) {
      const start = inFlight.get(e.issueId);
      const end = atMs(e);
      if (start != null && end != null && end >= start) {
        issueStepDurationsSec.push({
          issueId: e.issueId,
          outcome: e.event === 'ISSUE_FIXED' ? 'fixed' : 'skipped',
          seconds: (end - start) / 1000,
          attempts: e.attempts ?? null,
          startedAt: new Date(start).toISOString(),
          endedAt: new Date(end).toISOString()
        });
      }
      inFlight.delete(e.issueId);
    }
  }

  return {
    triageSeconds: triageSec,
    issueStepDurationsSec,
    lastIssueStepSeconds: issueStepDurationsSec.length ? issueStepDurationsSec.at(-1).seconds : null
  };
}

function computeActiveStage({ progress, lastEvent }) {
  const triageDone = !!progress?.triage?.completed;

  // If triage hasn’t started (or is unknown), highlight the source stage.
  if (!triageDone) {
    if (!lastEvent) return 'target';
    const ev = lastEvent.event;
    if (ev === 'TRIAGE_STARTED' || String(ev ?? '').startsWith('TRIAGE_')) return 'triage';
    return 'target';
  }

  if (!lastEvent) return 'checkpoint';
  const ev = lastEvent.event;

  if (ev === 'PROGRESS_SAVED' || ev === 'LOGGER_FINALIZED' || ev === 'RUN_COMPLETED') return 'checkpoint';

  // Fixer-ish events.
  if (
    ev === 'ISSUE_STEP_STARTED' ||
    ev === 'ISSUE_FIXED' ||
    ev === 'ISSUE_SKIPPED' ||
    ev === 'SKIP_ALREADY_PROCESSED' ||
    ev === 'BATCH_COMPLETED_HAS_UNPROCESSED' ||
    ev === 'TRIAGE_SKIPPED_AFTER_RETRIES'
  ) {
    return 'fixer';
  }

  return 'fixer';
}

async function execGitDiff() {
  if (!(await fileExists(targetRepoDir))) {
    return { diff: '', error: 'target-repo not found' };
  }

  try {
    return await new Promise((resolve) => {
      execFile('git', ['diff'], { cwd: targetRepoDir, shell: false, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          resolve({ diff: '', error: err.message || String(err), stderr: String(stderr ?? '') });
        } else {
          resolve({ diff: stdout ?? '' });
        }
      });
    });
  } catch (e) {
    return { diff: '', error: e?.message ?? String(e) };
  }
}

async function collectState() {
  const [progress, issues, runLog] = await Promise.all([
    safeReadJson(progressPath, {}),
    safeReadJson(issuesPath, []),
    readLatestRunLog()
  ]);

  const events = runLog.events ?? [];
  const fixed = events.filter((e) => e?.event === 'ISSUE_FIXED');
  const skipped = events.filter((e) => e?.event === 'ISSUE_SKIPPED');
  const restarts = events.filter((e) => e?.event === 'RESTART_DETECTED').length;

  const durations = computeDurations(events);
  const lastEvent = runLog.lastJsonEvents?.at(-1) ?? null;
  const activeStage = computeActiveStage({ progress, lastEvent });

  const shift = await getLatestShiftDurationSec();

    const targetDiff = await execGitDiff();

  const morningReportPath = path.join(workspaceRoot, 'MORNING_REPORT.md');
  let morningReport = null;
  try {
    morningReport = stripBom(await fs.readFile(morningReportPath, 'utf8'));
  } catch {
    morningReport = null;
  }

  return {
    progress,
    issues,
    morningReport,
    logData: {
      latestLogFile: runLog.fileName,
      firstEventAt: runLog.firstAt,
      lastEventAt: runLog.lastAt,
      stepDurations: {
        triageSeconds: durations.triageSeconds,
        lastIssueStepSeconds: durations.lastIssueStepSeconds,
        issueStepDurationsSec: durations.issueStepDurationsSec
      },
      lastEvents: runLog.lastJsonEvents ?? [],
      shiftSeconds: shift?.durationSec ?? null,
      shiftLogFile: shift?.fileName ?? null,
      metrics: {
        issuesFixed: fixed.length,
        issuesSkipped: skipped.length,
        crashRestarts: restarts
      },
      activeStage
    },
    targetDiff
  };
}

async function sendJson(res, status, payload) {
  const raw = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(raw)
  });
  res.end(raw);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);

    if (req.method === 'GET' && url.pathname === '/') {
      const htmlPath = path.join(cwd, 'scripts', 'dashboard.html');
      const html = await fs.readFile(htmlPath, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const state = await collectState();
      await sendJson(res, 200, state);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Server error: ${e?.message ?? String(e)}`);
  }
});

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`Dashboard listening on http://${HOST}:${PORT}`);
});
