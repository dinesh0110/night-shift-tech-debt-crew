import path from 'node:path';
import fs from 'node:fs/promises';

import { execFile } from './runCommand.js';

async function writeTempPatchFile(repoDir, patch) {
  const name = `.omega-tmp-patch-${Date.now()}-${Math.random().toString(16).slice(2)}.patch`;
  const filePath = path.join(repoDir, name);
  await fs.writeFile(filePath, patch, 'utf8');
  return filePath;
}

// Run `git <subcommand> <args>` inside `repoDir`.
// - Returns stdout (string) on success.
// - Throws on non-zero exit.
// - Special-case: when subcommand is `apply` and `stdinPatch` is a string, writes it to a temp file and passes it to `git apply`.
export async function execGit(repoDir, subcommand, args = [], stdinPatch) {
  if (subcommand === 'apply' && typeof stdinPatch === 'string') {
    const patchFile = await writeTempPatchFile(repoDir, stdinPatch);
    try {
      const allArgs = [subcommand, ...args, patchFile];
      const { stdout } = await execFile('git', allArgs, { cwd: repoDir });
      return stdout;
    } finally {
      try {
        await fs.unlink(patchFile);
      } catch {
        // ignore
      }
    }
  }

  const fullArgs = [subcommand, ...args];
  const { stdout } = await execFile('git', fullArgs, { cwd: repoDir });
  return stdout;
}
