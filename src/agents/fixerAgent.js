import { tryOmegaFix } from './tryOmega.js';

export async function fixSingleIssueWithRetries({
  issue,
  target,
  modelConfig,
  teamConfig,
  logger,
  maxRetries
}) {
  let lastErr = null;
  const maxAttempts = teamConfig.fixer.maxFixAttemptsPerIssue ?? (1 + (maxRetries ?? 2));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await logger.append(
        { event: 'FIXER_ATTEMPT_STARTED', at: new Date().toISOString(), attempt, issueId: issue.id },
        `Fix attempt ${attempt} for ${issue.id}`
      );

      const result = await tryOmegaFix({ issue, target, modelConfig });

      await logger.append(
        { event: 'FIXER_ATTEMPT_SUCCEEDED', at: new Date().toISOString(), attempt, issueId: issue.id },
        `Fix attempt ${attempt} for ${issue.id} succeeded`
      );

      return { ...result, attempts: attempt };
    } catch (err) {
      lastErr = err;
      await logger.append(
        { event: 'STEP_ERROR', at: new Date().toISOString(), attempt, step: 'fixer', issueId: issue.id, error: String(err) },
        `Fix attempt ${attempt} for ${issue.id} failed`
      );
    }
  }

  return {
    issueId: issue.id,
    outcome: 'skipped',
    attempts: maxAttempts,
    reason: lastErr ? String(lastErr) : 'Unknown failure after retries'
  };
}

export function validateFixerResult({ issue, result }) {
  if (!result || typeof result !== 'object') {
    return { outcome: 'skipped', reason: 'Missing fixer result object' };
  }

  if (result.issueId && result.issueId !== issue.id) {
    return { outcome: 'skipped', reason: `Fixer returned mismatched issueId=${result.issueId}` };
  }

  if (result.outcome === 'fixed') {
    if (!result.summary || typeof result.summary !== 'string') {
      return { outcome: 'skipped', reason: 'Fixer claimed fixed but missing summary' };
    }
    return { outcome: 'fixed', summary: result.summary };
  }

  if (result.outcome === 'skipped') {
    return { outcome: 'skipped', reason: result.reason || 'Fixer skipped (no reason provided)' };
  }

  return { outcome: 'skipped', reason: `Unknown fixer outcome: ${String(result.outcome)}` };
}
