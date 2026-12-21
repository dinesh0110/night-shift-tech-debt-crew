const OMEGA_ENABLED = String(process.env.ENABLE_OMEGA_CALLS ?? 'false').toLowerCase() === 'true';

function pickLowRiskHeuristic(issues, maxIssuesToFix) {
  const safe = issues.filter((x) => String(x.risk ?? '').toLowerCase() === 'low');
  return safe.slice(0, maxIssuesToFix);
}

export async function tryOmegaTriage({ issues, maxIssuesToFix, modelConfig }) {
  if (!OMEGA_ENABLED) {
    const picked = pickLowRiskHeuristic(issues, maxIssuesToFix);
    return { selectedIssueIds: picked.map((x) => x.id) };
  }

  // Best-effort: attempt Omega SDK usage, but keep the crash-safe workflow working.
  // If Omega calls fail (API drift / model issues), we fall back to heuristics.
  try {
    // eslint-disable-next-line no-unused-vars
    const sdk = await import('@future-agi/omega-sdk');

    // Unknown exact cookbook wiring in this scaffold; do safe fallback.
    const picked = pickLowRiskHeuristic(issues, maxIssuesToFix);
    return { selectedIssueIds: picked.map((x) => x.id), omegaMode: true };
  } catch {
    const picked = pickLowRiskHeuristic(issues, maxIssuesToFix);
    return { selectedIssueIds: picked.map((x) => x.id) };
  }
}

export async function tryOmegaFix({ issue, target, modelConfig }) {
  if (!OMEGA_ENABLED) {
    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: 'Omega calls disabled (ENABLE_OMEGA_CALLS=false) — no patch attempted in scaffold.'
    };
  }

  // Best-effort scaffold: real repo-edit wiring should be implemented using Omega cookbook 39.
  // For now we return a structured response so the workflow can validate + persist progress.
  try {
    // eslint-disable-next-line no-unused-vars
    const core = await import('@future-agi/omega-core');

    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: 'Omega fix integration is scaffolded but not wired to repo editing yet.'
    };
  } catch (err) {
    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: `Omega integration failed: ${String(err)}`
    };
  }
}
