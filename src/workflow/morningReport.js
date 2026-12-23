import fs from 'node:fs/promises';

function formatDuration(seconds) {
  const s = Number(seconds ?? 0);
  if (!Number.isFinite(s) || s < 1) return '< 1s';
  if (s < 60) return `${Math.round(s)}s`;
  const mins = Math.floor(s / 60);
  const secs = Math.round(s % 60);
  return `${mins}m ${secs}s`;
}

function bulletList(items) {
  if (!items || items.length === 0) return '- None.';
  return items.join('\n');
}

export async function parseMorningReportStats({ logPath }) {
  const raw = await fs.readFile(logPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);

  const parsed = [];
  for (const line of lines) {
    try {
      parsed.push(JSON.parse(line));
    } catch {
      // ignore malformed log lines
    }
  }

  const startEvent = parsed.find((e) => e.event === 'START_RUN');
  const endEvent = [...parsed].reverse().find((e) => e.event === 'RUN_COMPLETED');

  const durationSec =
    startEvent && endEvent ? Math.max(0, (new Date(endEvent.at) - new Date(startEvent.at)) / 1000) : 0;

  const fixed = parsed.filter((e) => e.event === 'ISSUE_FIXED');
  const skipped = parsed.filter((e) => e.event === 'ISSUE_SKIPPED');
  const restarts = parsed.filter((e) => e.event === 'RESTART_DETECTED').length;
  const stepErrors = parsed.filter((e) => e.event === 'STEP_ERROR').length;

  return {
    runId: startEvent?.runId ?? 'unknown',
    startedAt: startEvent?.at ?? new Date().toISOString(),
    completedAt: endEvent?.at ?? new Date().toISOString(),
    durationSec,
    fixed,
    skipped,
    restarts,
    stepErrors
  };
}

export async function writeMorningReport({ morningReportPath, stats, teamName = 'Tech Debt Night Crew' }) {
  const fixedCount = stats.fixed?.length ?? 0;
  const skippedCount = stats.skipped?.length ?? 0;
  const totalProcessed = fixedCount + skippedCount;

  const fixedList = bulletList(
    (stats.fixed ?? []).map(
      (item) => `- ${item.issueId} (attempts: ${item.attempts ?? 1})`
    )
  );

  const skippedList = bulletList(
    (stats.skipped ?? []).map(
      (item) => `- ${item.issueId} (attempts: ${item.attempts ?? 1}) - ${item.reason ?? 'Skipped'}`
    )
  );

  const markdown = [
    `# MORNING_REPORT - ${teamName}`,
    '',
    `**Run ID:** \`${stats.runId}\``,
    `**Started:** ${stats.startedAt}`,
    `**Completed:** ${stats.completedAt}`,
    '',
    '## Summary',
    '',
    '| Metric | Value |',
    '|---|---:',
    `| Duration | ${formatDuration(stats.durationSec)} |`,
    `| Issues Fixed | ${fixedCount} |`,
    `| Issues Skipped | ${skippedCount} |`,
    `| Crash Restarts | ${stats.restarts ?? 0} |`,
    `| Retry Errors | ${stats.stepErrors ?? 0} |`,
    '',
    '## Fixed Issues',
    fixedList,
    '',
    '## Skipped Issues',
    skippedList,
    '',
    '## Follow-Up Actions',
    `1. Review ${totalProcessed} processed issue(s) via \`runs/run-*.log\` and repository diffs before merging.`,
    '2. For skipped issues, re-check inputs (issue description, file paths, and patch applicability) and re-run the shift.',
    '3. Ensure CI passes after applying patches to the target repository.'
  ].join('\n');

  await fs.writeFile(morningReportPath, markdown, 'utf8');
}
