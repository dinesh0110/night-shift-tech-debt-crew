import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export function writeJson(filePath, value) {
  return fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

export async function createFileRepo(dir, { filePath, content }) {
  await fs.mkdir(dir, { recursive: true });
  const full = path.join(dir, filePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
}

export async function setupRunTeamWorkspace(prefix, initialContent, issues) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const targetDir = path.join(workspace, 'target-repo');
  await createFileRepo(targetDir, { filePath: 'a.txt', content: initialContent });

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
