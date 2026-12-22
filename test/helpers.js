import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

export function runGit(cmd, cwd) {
  return execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8', env: process.env });
}

export function writeJson(filePath, value) {
  return fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

export async function createGitRepo(dir, { filePath, content }) {
  await fs.mkdir(dir, { recursive: true });
  runGit('git init', dir);
  runGit('git config user.email "test@example.com"', dir);
  runGit('git config user.name "Test"', dir);

  const full = path.join(dir, filePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');

  runGit(`git add ${JSON.stringify(filePath).slice(1, -1)}`, dir);
  runGit('git commit -m "init"', dir);
}

export async function setupRunTeamWorkspace(prefix, initialContent, issues) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const targetDir = path.join(workspace, 'target-repo');
  await createGitRepo(targetDir, { filePath: 'a.txt', content: initialContent });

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
  await writeJson(path.join(workspace, 'issues.json'), issues);

  return { workspace, targetDir };
}
