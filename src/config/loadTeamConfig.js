import fs from 'node:fs/promises';
import path from 'node:path';

export async function loadTeamConfig() {
  const p = path.join(process.cwd(), 'config', 'team.config.json');
  const raw = await fs.readFile(p, 'utf8');
  return JSON.parse(raw);
}
