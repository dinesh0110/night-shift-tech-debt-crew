import fs from 'node:fs/promises';
import path from 'node:path';

import { execFile } from '../utils/runCommand.js';

async function dirExists(p) {
  try {
    const stat = await fs.stat(p);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function ensureTargetRepo({ workspaceRoot, logger }) {
  const targetGitUrl = process.env.TARGET_REPO_GIT_URL;
  const targetDir = process.env.TARGET_REPO_DIR || 'target-repo';
  const cloneDir = path.join(workspaceRoot, targetDir);
  const skipClone = String(process.env.SKIP_CLONE ?? 'false').toLowerCase() === 'true';

  if (!targetGitUrl) {
    throw new Error('TARGET_REPO_GIT_URL missing in .env');
  }

  const exists = await dirExists(cloneDir);
  if (!exists) {
    if (skipClone) {
      throw new Error(`SKIP_CLONE=true but target repo dir does not exist: ${cloneDir}`);
    }

    await logger.append({ event: 'TARGET_CLONE_STARTED', at: new Date().toISOString(), cloneDir }, `Cloning target repo to ${cloneDir}`);
    await execFile('git', ['clone', targetGitUrl, cloneDir], { cwd: workspaceRoot });
  } else {
    await logger.append({ event: 'TARGET_REUSED', at: new Date().toISOString(), cloneDir }, `Reusing existing target repo: ${cloneDir}`);
  }

  return { repoDir: cloneDir };
}
