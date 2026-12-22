import path from 'node:path';
import { exec } from './runCommand.js';
import fs from 'node:fs/promises';

function quoteArg(a) {
  const s = String(a);
  if (!s.includes(' ') && !s.includes('\t') && !s.includes('"')) return s;
  // Wrap in double quotes and escape embedded double quotes.
  return `"${s.replace(/"/g, '\\"')}"`;
}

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
      const allArgs = [...args, patchFile];
      const cmd = `git ${subcommand} ${allArgs.map(quoteArg).join(' ')}`;
      const { stdout } = await exec(cmd, { cwd: repoDir });
      return stdout;
    } finally {
      try {
        await fs.unlink(patchFile);
      } catch {
        // ignore
      }
    }
  }

  const cmd = `git ${subcommand} ${args.map(quoteArg).join(' ')}`.trim();
  const { stdout } = await exec(cmd, { cwd: repoDir });
  return stdout;
}
