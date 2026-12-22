import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { runTeam } from '../src/workflow/runTeam.js';
import { setupRunTeamWorkspace } from './helpers.js';

test('checkpoint persistence + restart continues after saved step', async () => {
  const issues = [
    {
      id: 'ISSUE-1',
      title: 'test patch 1',
      details: 'details',
      risk: 'low',
      test: {
        outcome: 'fixed',
        summary: 'test: A->B',
        patch: ['--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-const MSG = "A";', '+const MSG = "B";'].join('\n') + '\n'
      }
    },
    {
      id: 'ISSUE-2',
      title: 'test patch 2',
      details: 'details',
      risk: 'low',
      test: {
        outcome: 'fixed',
        summary: 'test: B->C',
        patch: ['--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-const MSG = "B";', '+const MSG = "C";'].join('\n') + '\n'
      }
    }
  ];

  const { workspace, targetDir } = await setupRunTeamWorkspace(
    'tech-debt-night-crew-runteam-',
    'const MSG = "A";\n',
    issues
  );

  const oldCwd = process.cwd();
  process.chdir(workspace);

  const testEnv = {
    ENABLE_OMEGA_CALLS: 'true',
    OMEGA_TEST_MODE: 'scripted',
    TARGET_REPO_GIT_URL: 'https://example.invalid',
    TARGET_REPO_DIR: 'target-repo',
    SKIP_CLONE: 'true'
  };

  try {
    Object.assign(process.env, testEnv, { TEST_STOP_AFTER_ISSUE_ID: 'ISSUE-1' });

    try {
      await runTeam();
      assert.fail('Expected runTeam to stop due to TEST_STOP_AFTER_ISSUE_ID');
    } catch (e) {
      assert.equal(String(e.message ?? e), 'TEST_STOP_AFTER_ISSUE_ID');
    }

    const progressPath = path.join(workspace, 'runs', 'progress.json');
    const progress = JSON.parse(await fs.readFile(progressPath, 'utf8'));
    assert.equal(progress.processed['ISSUE-1'].outcome, 'fixed');
    assert.equal(progress.nextIssueIndex, 1);

    delete process.env.TEST_STOP_AFTER_ISSUE_ID;
    await runTeam();

    const reportPath = path.join(workspace, 'MORNING_REPORT.md');
    assert.equal((await fs.stat(reportPath)).isFile(), true);

    const updated = await fs.readFile(path.join(targetDir, 'a.txt'), 'utf8');
    assert.ok(updated.includes('"C"'));
  } finally {
    process.chdir(oldCwd);
    for (const key of [...Object.keys(testEnv), 'TEST_STOP_AFTER_ISSUE_ID']) {
      delete process.env[key];
    }
  }
});
