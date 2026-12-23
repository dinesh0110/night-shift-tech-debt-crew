import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { runTeam } from '../src/workflow/runTeam.js';
import { setupRunTeamWorkspace } from './helpers.js';

test('fixer retries up to the configured max attempts, then succeeds on later attempt in scripted mode', async () => {
  const issues = [
    {
      id: 'ISSUE-RETRY',
      title: 'retry test',
      details: 'details',
      risk: 'low',
      test: {
        outcome: 'fixed',
        summary: 'test: X->Y',
        failUntilAttempt: 2,
        patch: ['--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-const MSG = "X";', '+const MSG = "Y";'].join('\n') + '\n'
      }
    }
  ];

  const { workspace, targetDir } = await setupRunTeamWorkspace(
    'tech-debt-night-crew-retry-',
    'const MSG = "X";\n',
    issues
  );

  const oldCwd = process.cwd();
  process.chdir(workspace);

  const testEnv = {
    ENABLE_OMEGA_CALLS: 'true',
    OMEGA_TEST_MODE: 'scripted',
    OMEGA_PATCH_APPLY_MODE: 'js',
    TARGET_REPO_GIT_URL: 'https://example.invalid',
    TARGET_REPO_DIR: 'target-repo',
    SKIP_CLONE: 'true'
  };

  try {
    Object.assign(process.env, testEnv);
    await runTeam();

    const progressPath = path.join(workspace, 'runs', 'progress.json');
    const progress = JSON.parse(await fs.readFile(progressPath, 'utf8'));
    assert.equal(progress.processed['ISSUE-RETRY'].outcome, 'fixed');
    assert.equal(progress.processed['ISSUE-RETRY'].attempts, 3);

    const updated = await fs.readFile(path.join(targetDir, 'a.txt'), 'utf8');
    assert.ok(updated.includes('"Y"'));
  } finally {
    process.chdir(oldCwd);
    for (const key of Object.keys(testEnv)) {
      delete process.env[key];
    }
  }
});
