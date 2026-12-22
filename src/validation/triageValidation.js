export function validateTriageSelection({ issues, selection, maxIssuesToFix }) {
  if (!selection || typeof selection !== 'object') {
    throw new Error('Triage selection missing or invalid');
  }

  const selectedIssueIds = selection.selectedIssueIds;
  if (!Array.isArray(selectedIssueIds)) {
    throw new Error('Triage selection.selectedIssueIds must be an array');
  }

  const issuesById = new Map(issues.map((x) => [x.id, x]));
  for (const id of selectedIssueIds) {
    const issue = issuesById.get(id);
    if (!issue) {
      throw new Error(`Triage selected unknown issueId=${id}`);
    }
    const risk = String(issue.risk ?? '').toLowerCase();
    if (risk !== 'low') {
      throw new Error(`Triage selected non-low-risk issueId=${id}`);
    }
    const details = String(issue.details ?? issue.description ?? '');
    // “Small” heuristic: bound description size so we don’t ask the model to fix a novel.
    if (details.length > 800) {
      throw new Error(`Triage selected too-large issueId=${id}`);
    }
  }

  const unique = Array.from(new Set(selectedIssueIds));
  if (unique.length !== selectedIssueIds.length) {
    throw new Error('Triage selection must not contain duplicate issueIds');
  }

  if (typeof maxIssuesToFix === 'number' && unique.length > maxIssuesToFix) {
    throw new Error(`Triage selected too many issues: ${unique.length} > ${maxIssuesToFix}`);
  }

  return { selectedIssueIds: unique };
}
