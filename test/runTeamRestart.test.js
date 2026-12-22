import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

import { runTeam } from '../src/workflow/runTeam.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tech-debt-night-crew-runteam-'));
}

function run(cmd, cwd) {
  return execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8', env: process.env });
}

async function initGitRepo(dir, { filePath, content }) {
  run('git init', dir);
  run('git config user.email "test@example.com"', dir);
  run('git config user.name "Test"', dir);
  const full = path.join(dir, filePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
  run(`git add ${JSON.stringify(filePath).slice(1, -1)}`, dir);
  run('git commit -m "init"', dir);
}

function writeJson(filePath, value) {
  return fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

test('checkpoint persistence + restart continues after saved step', async () => {
  const workspace = await tmpDir();
  const targetDir = path.join(workspace, 'target-repo');
  await fs.mkdir(targetDir, { recursive: true });
  await initGitRepo(targetDir, { filePath: 'a.txt', content: 'const MSG = "A";\n' });

  // Workspace files expected by runTeam
  await fs.mkdir(path.join(workspace, 'config'), { recursive: true });
  await writeJson(path.join(workspace, 'config', 'model.config.json'), {
    provider: 'ollama',
    ollama: { baseUrl: 'http://localhost:11434', model: 'qwen2.5-coder:7b' },
    maxRetriesPerStep: 2
  });
  await writeJson(path.join(workspace, 'config', 'team.config.json'), {
    teamName: 'Tech Debt Night Crew',
    triage: { maxIssuesToFix: 5 },
    fixer: { maxFixAttemptsPerIssue: 3, expectedOneIssuePerStep: true }
  });

  // Two low-risk issues, each with a scripted patch.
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

  await writeJson(path.join(workspace, 'issues.json'), issues);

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
    // First run: stop after ISSUE-1 saved.
    Object.assign(process.env, testEnv, { TEST_STOP_AFTER_ISSUE_ID: 'ISSUE-1' });

    try {
      await runTeam();
      assert.fail('Expected runTeam to stop due to TEST_STOP_AFTER_ISSUE_ID');
    } catch (e) {
      assert.equal(String(e.message ?? e), 'TEST_STOP_AFTER_ISSUE_ID');
    }

    // Progress should show ISSUE-1 processed and nextIssueIndex advanced.
    const progressPath = path.join(workspace, 'runs', 'progress.json');
    const progressRaw = await fs.readFile(progressPath, 'utf8');
    const progress = JSON.parse(progressRaw);
    assert.equal(progress.processed['ISSUE-1'].outcome, 'fixed');
    assert.equal(progress.nextIssueIndex, 1);

    // Second run: resume and finish.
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
