import { tryOmegaTriage } from './tryOmega.js';
import { validateTriageSelection } from '../validation/triageValidation.js';

export async function triageIssuesWithRetries({
  issues,
  maxIssuesToFix,
  modelConfig,
  logger,
  maxRetries
}) {
  let lastErr = null;
  const maxAttempts = 1 + (maxRetries ?? 2);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await logger.append({ event: 'TRIAGE_ATTEMPT_STARTED', at: new Date().toISOString(), attempt }, `Triage attempt ${attempt}`);

      const selection = await tryOmegaTriage({ issues, maxIssuesToFix, modelConfig });
      const validated = validateTriageSelection({ issues, selection, maxIssuesToFix });

      await logger.append(
        { event: 'TRIAGE_ATTEMPT_SUCCEEDED', at: new Date().toISOString(), attempt },
        `Triage attempt ${attempt} succeeded`
      );

      return validated;
    } catch (err) {
      lastErr = err;
      await logger.append(
        { event: 'STEP_ERROR', at: new Date().toISOString(), attempt, step: 'triage', error: String(err) },
        `Triage attempt ${attempt} failed`
      );
    }
  }

  // Reliability rule: after retries, we must SKIP and record why (never throw here).
  return {
    selectedIssueIds: [],
    skipped: true,
    reason: `Triage failed after ${maxAttempts} attempt(s): ${lastErr ? String(lastErr) : 'unknown error'}`
  };
}

