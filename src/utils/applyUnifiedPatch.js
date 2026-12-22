import { execGit } from './gitExec.js';

export async function applyUnifiedPatchAndVerify({ repoDir, patch }) {
  if (!patch || typeof patch !== 'string') {
    throw new Error('Missing unified patch string');
  }

  const normalizedPatch = patch.replace(/\r\n/g, '\n').replace(/\n?$/, '\n');

  await execGit(repoDir, 'apply', ['--check'], normalizedPatch);
  await execGit(repoDir, 'apply', [], normalizedPatch);

  const diffNames = await execGit(repoDir, 'diff', ['--name-only']);
  const names = String(diffNames ?? '')
    .split(/\r?\n/)
    .filter(Boolean);

  const changedFiles = names.filter(Boolean);
  if (changedFiles.length === 0) {
    return { changedFiles, changed: false };
  }

  return { changedFiles, changed: true };
}
