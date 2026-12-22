import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

import { runTeam } from '../src/workflow/runTeam.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tech-debt-night-crew-retry-'));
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

test('fixer retries up to the configured max attempts, then succeeds on later attempt in scripted mode', async () => {
  const workspace = await tmpDir();
  const targetDir = path.join(workspace, 'target-repo');
  await fs.mkdir(targetDir, { recursive: true });
  await initGitRepo(targetDir, { filePath: 'a.txt', content: 'const MSG = "X";\n' });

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
