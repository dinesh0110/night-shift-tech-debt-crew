export function validateTriageSelection({ issues, selection }) {
  if (!selection || typeof selection !== 'object') {
    throw new Error('Triage selection missing or invalid');
  }

  const selectedIssueIds = selection.selectedIssueIds;
  if (!Array.isArray(selectedIssueIds)) {
    throw new Error('Triage selection.selectedIssueIds must be an array');
  }

  const issueIds = new Set(issues.map((x) => x.id));
  for (const id of selectedIssueIds) {
    if (!issueIds.has(id)) {
      throw new Error(`Triage selected unknown issueId=${id}`);
    }
  }

  const unique = Array.from(new Set(selectedIssueIds));
  if (unique.length !== selectedIssueIds.length) {
    throw new Error('Triage selection must not contain duplicate issueIds');
  }

  return { selectedIssueIds: unique };
}
