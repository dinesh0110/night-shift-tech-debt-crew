import dotenv from 'dotenv';
import { runTeam } from './workflow/runTeam.js';

dotenv.config();

try {
  await runTeam();
} catch (err) {
  // eslint-disable-next-line no-console
  console.error('Fatal error while running Tech Debt Night Crew:', err);
  process.exitCode = 1;
}
