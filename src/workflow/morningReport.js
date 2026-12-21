import fs from 'node:fs/promises';

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export async function parseMorningReportStats({ logPath }) {
  const raw = await fs.readFile(logPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);

  let startedAt = null;
  let completedAt = null;
  let issuesFixed = 0;
  let issuesSkipped = 0;
  let stepErrors = 0;
  let restartEvents = 0;

  for (const line of lines) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }

    switch (event.event) {
      case 'START_RUN':
        startedAt = event.at;
        break;
      case 'RUN_COMPLETED':
        completedAt = event.at;
        break;
      case 'ISSUE_FIXED':
        issuesFixed += 1;
        break;
      case 'ISSUE_SKIPPED':
        issuesSkipped += 1;
        break;
      case 'RESTART_DETECTED':
        restartEvents += 1;
        break;
      case 'STEP_ERROR':
        stepErrors += 1;
        break;
      default:
        break;
    }
  }

  const started = startedAt ? Date.parse(startedAt) : null;
  const completed = completedAt ? Date.parse(completedAt) : null;
  const durationMs = started != null && completed != null ? completed - started : null;

  return {
    issuesFixed,
    issuesSkipped,
    issuesFailed: stepErrors,
    restartEvents,
    durationLabel: durationMs != null ? formatDuration(durationMs) : 'unknown'
  };
}

export async function writeMorningReport({ morningReportPath, stats, teamName }) {
  const tlDr = `Worked ${stats.durationLabel}, fixed ${stats.issuesFixed}, skipped ${stats.issuesSkipped}, and saw ${stats.issuesFailed} retry/validation errors. Restarts: ${stats.restartEvents}. Absolute pro. ✨`;

  const content = [
    `# MORNING_REPORT — ${teamName}`,
    '',
    '## TL;DR',
    tlDr,
    '',
    '## What got fixed',
    stats.issuesFixed === 0 ? '- None yet.' : `- ${stats.issuesFixed} issue(s) fixed.` ,
    '',
    '## What got skipped (and why)',
    stats.issuesSkipped === 0
      ? '- None skipped.'
      : `- ${stats.issuesSkipped} issue(s) skipped after retries/validation. (Reasons are in the run log.)`,
    '',
    '## What broke',
    stats.issuesFailed === 0 ? '- Nothing broke (no recorded step errors).' : `- ${stats.issuesFailed} step error(s); see logs for exact causes.`,
    '',
    '## Next move',
    '- Wire the Omega cookbook 39 tool-based patching so “fixed” can actually happen, and tighten validation to reduce skips.'
  ].join('\n');

  // Keep the report short (<25 lines) by construction.
  await fs.writeFile(morningReportPath, content, 'utf8');
}
