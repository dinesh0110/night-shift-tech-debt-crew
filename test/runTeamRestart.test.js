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
    OMEGA_PATCH_APPLY_MODE: 'js',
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
    const progressAfterFirst = JSON.parse(await fs.readFile(progressPath, 'utf8'));
    assert.equal(progressAfterFirst.processed['ISSUE-1'].outcome, 'fixed');
    assert.equal(progressAfterFirst.processed['ISSUE-1'].attempts, 1);
    assert.equal(progressAfterFirst.nextIssueIndex, 1);

    delete process.env.TEST_STOP_AFTER_ISSUE_ID;
    await runTeam();

    // Ensure ISSUE-1 was not redone.
    const progressAfterSecond = JSON.parse(await fs.readFile(progressPath, 'utf8'));
    assert.equal(progressAfterSecond.processed['ISSUE-1'].outcome, 'fixed');
    assert.equal(progressAfterSecond.processed['ISSUE-1'].attempts, 1);

    const reportPath = path.join(workspace, 'MORNING_REPORT.md');
    assert.equal((await fs.stat(reportPath)).isFile(), true);

    const report = await fs.readFile(reportPath, 'utf8');

    // Recompute summary stats from the actual run log and verify they appear in MORNING_REPORT.
    const runsDir = path.join(workspace, 'runs');
    const runLogs = (await fs.readdir(runsDir))
      .filter((n) => n.startsWith('run-') && n.endsWith('.log'))
      .sort();
    const latestLog = runLogs.at(-1);
    assert.ok(latestLog, 'Expected a run log file');

    const logText = await fs.readFile(path.join(runsDir, latestLog), 'utf8');
    const events = logText
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));

    const fixedCount = events.filter((e) => e.event === 'ISSUE_FIXED').length;
    const skippedCount = events.filter((e) => e.event === 'ISSUE_SKIPPED').length;
    const restartCount = events.filter((e) => e.event === 'RESTART_DETECTED').length;
    const retryErrors = events.filter((e) => e.event === 'STEP_ERROR').length;

    assert.ok(report.includes(`| Issues Fixed | ${fixedCount} |`), 'MORNING_REPORT fixed count mismatch');
    assert.ok(report.includes(`| Issues Skipped | ${skippedCount} |`), 'MORNING_REPORT skipped count mismatch');
    assert.ok(report.includes(`| Crash Restarts | ${restartCount} |`), 'MORNING_REPORT restart count mismatch');
    assert.ok(report.includes(`| Retry Errors | ${retryErrors} |`), 'MORNING_REPORT retry errors mismatch');

    const updated = await fs.readFile(path.join(targetDir, 'a.txt'), 'utf8');
    assert.ok(updated.includes('"C"'));
  } finally {
    process.chdir(oldCwd);
    for (const key of [...Object.keys(testEnv), 'TEST_STOP_AFTER_ISSUE_ID']) {
      delete process.env[key];
    }
  }
});
