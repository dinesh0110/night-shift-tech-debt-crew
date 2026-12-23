import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import { createLogger, finalizeLogger } from './runLog.js';
import { createProgressStore } from './progressStore.js';
import { parseMorningReportStats, writeMorningReport } from './morningReport.js';
import { loadJsonFile } from '../utils/loadJsonFile.js';
import { ensureTargetRepo } from '../target/ensureTargetRepo.js';
import { validateTriageSelection } from '../validation/triageValidation.js';
import { loadTeamConfig } from '../config/loadTeamConfig.js';
import { triageIssuesWithRetries } from '../agents/triageAgent.js';
import { fixSingleIssueWithRetries, validateFixerResult } from '../agents/fixerAgent.js';

function formatRunTimestamp(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}-${ss}`;
}

function getSelectedIssues(issues, selectedIssueIds) {
  const selectedSet = new Set(selectedIssueIds);
  return issues.filter((x) => selectedSet.has(x.id));
}

export async function runTeam() {
  const workspaceRoot = process.cwd();
  const runsDir = path.join(workspaceRoot, 'runs');
  await fs.mkdir(runsDir, { recursive: true });

  const runStamp = formatRunTimestamp(new Date());
  const runId = crypto.randomBytes(16).toString('hex');

  const logPath = path.join(runsDir, `run-${runStamp}.log`);
  const progressPath = path.join(runsDir, 'progress.json');

  const logger = await createLogger(logPath);

  const modelConfig = await loadJsonFile(path.join(workspaceRoot, 'config', 'model.config.json'));
  const teamConfig = await loadTeamConfig();

  const progressStore = createProgressStore({ progressPath, logger });

  const progress = await progressStore.loadOrInit();

  await logger.append({ event: 'START_RUN', at: new Date().toISOString(), runId }, 'Run started');

  // Restart detection
  const wasIncomplete = progress?.run?.activeRunId && !progress.run.completedAt;
  if (wasIncomplete) {
    progress.run.restartCount = (progress.run.restartCount ?? 0) + 1;
    await logger.append({ event: 'RESTART_DETECTED', at: new Date().toISOString(), restartCount: progress.run.restartCount }, 'Restart detected');
  } else {
    progress.run.restartCount = progress.run.restartCount ?? 0;
  }

  progress.run.activeRunId = runId;
  progress.run.startedAt = new Date().toISOString();
  progress.run.completed = false;
  progress.run.completedAt = null;

  // Save immediately so hard kills still resume cleanly.
  await progressStore.save(progress);

  const target = await ensureTargetRepo({ workspaceRoot, logger });

  const issuesPath = path.join(workspaceRoot, 'issues.json');
  const issues = await loadJsonFile(issuesPath);

  // ---- TRIAGE STEP ----
  if (!progress?.triage?.completed) {
    await logger.append({ event: 'TRIAGE_STARTED', at: new Date().toISOString() }, 'Triage started');

    const selection = await triageIssuesWithRetries({
      issues,
      maxIssuesToFix: teamConfig.triage.maxIssuesToFix,
      modelConfig,
      logger,
      maxRetries: modelConfig.maxRetriesPerStep ?? 2
    });

    // triageIssuesWithRetries returns either a normal selection or a skip marker.
    if (selection?.skipped) {
      progress.triage = {
        completed: true,
        outcome: 'skipped',
        reason: selection.reason || 'Triage skipped without a reason',
        selectedIssueIds: []
      };
      progress.nextIssueIndex = 0;

      await logger.append({ event: 'TRIAGE_SKIPPED_AFTER_RETRIES', at: new Date().toISOString(), reason: progress.triage.reason }, 'Triage skipped after retries');
      await progressStore.save(progress);
      await logger.append({ event: 'PROGRESS_SAVED', at: new Date().toISOString() }, 'Progress saved after triage skip');
    } else {
      const validated = validateTriageSelection({ issues, selection });

      progress.triage = {
        completed: true,
        outcome: 'completed',
        selectedIssueIds: validated.selectedIssueIds
      };
      progress.nextIssueIndex = 0;

      await logger.append({ event: 'TRIAGE_COMPLETED', at: new Date().toISOString(), selectedCount: validated.selectedIssueIds.length }, 'Triage completed');
      await progressStore.save(progress);
      await logger.append({ event: 'PROGRESS_SAVED', at: new Date().toISOString() }, 'Progress saved after triage');
    }
  } else {
    await logger.append({ event: 'TRIAGE_SKIPPED_ALREADY_COMPLETED', at: new Date().toISOString() }, 'Triage already completed; skipping');
  }

  const selectedIssueIds = progress.triage.selectedIssueIds;
  const selectedIssues = getSelectedIssues(issues, selectedIssueIds);

  // ---- FIXER LOOP (one issue per finished step) ----
  for (let i = progress.nextIssueIndex; i < selectedIssues.length; i++) {
    const issue = selectedIssues[i];
    const issueId = issue.id;

    if (progress.processed?.[issueId]) {
      progress.nextIssueIndex = i + 1;
      await logger.append({ event: 'SKIP_ALREADY_PROCESSED', at: new Date().toISOString(), issueId }, `Already processed: ${issueId}`);
      await progressStore.save(progress);
      await logger.append({ event: 'PROGRESS_SAVED', at: new Date().toISOString() }, 'Progress saved (already processed safeguard)');
      continue;
    }

    await logger.append({ event: 'ISSUE_STEP_STARTED', at: new Date().toISOString(), issueId }, `Fix step started: ${issueId}`);

    const fixResult = await fixSingleIssueWithRetries({
      issue,
      target,
      modelConfig,
      teamConfig,
      logger,
      maxRetries: modelConfig.maxRetriesPerStep ?? 2
    });

    const validatedFix = validateFixerResult({ issue, result: fixResult });

    progress.processed ??= {};
    progress.processed[issueId] = {
      outcome: validatedFix.outcome,
      attempts: fixResult.attempts,
      summary: validatedFix.summary,
      reason: validatedFix.reason,
      finishedAt: new Date().toISOString()
    };
    progress.nextIssueIndex = i + 1;

    if (validatedFix.outcome === 'fixed') {
      await logger.append({ event: 'ISSUE_FIXED', at: new Date().toISOString(), issueId, attempts: fixResult.attempts }, `Fixed ${issueId}`);
    } else {
      await logger.append(
        { event: 'ISSUE_SKIPPED', at: new Date().toISOString(), issueId, attempts: fixResult.attempts, reason: validatedFix.reason },
        `Skipped ${issueId}`
      );
    }

    await progressStore.save(progress);
    await logger.append({ event: 'PROGRESS_SAVED', at: new Date().toISOString(), issueId }, `Progress saved after ${issueId}`);

    if (process.env.TEST_STOP_AFTER_ISSUE_ID && String(process.env.TEST_STOP_AFTER_ISSUE_ID) === String(issueId)) {
      throw new Error('TEST_STOP_AFTER_ISSUE_ID');
    }
  }

  // If a shift deadline is configured and there are unprocessed issues remaining, queue the next batch.
  const deadlineTs = Number(process.env.SHIFT_DEADLINE_TS ?? 0);
  if (deadlineTs > 0) {
    const timeLeftMs = deadlineTs - Date.now();
    const hasUnprocessed = issues.some((it) => !progress.processed?.[it.id]);

    // Keep a small buffer so we do not start an additional triage too late.
    if (timeLeftMs > 30_000 && hasUnprocessed) {
      progress.triage.completed = false;
      progress.nextIssueIndex = 0;

      await logger.append(
        { event: 'BATCH_COMPLETED_HAS_UNPROCESSED', at: new Date().toISOString(), timeLeftMs },
        'Batch complete; scheduling next batch within the shift.'
      );
      await progressStore.save(progress);
      await finalizeLogger(logger);
      return;
    }
  }

  await logger.append({ event: 'RUN_COMPLETED', at: new Date().toISOString(), runId }, 'Run completed');

  const stats = await parseMorningReportStats({ logPath });
  const morningReportPath = path.join(workspaceRoot, 'MORNING_REPORT.md');
  await writeMorningReport({ morningReportPath, stats, teamName: teamConfig.teamName });

  progress.run.completedAt = new Date().toISOString();
  progress.run.completed = true;
  await progressStore.save(progress);

  await finalizeLogger(logger);
}
