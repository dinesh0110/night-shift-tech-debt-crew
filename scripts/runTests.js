import { run as runApplyUnifiedPatch } from '../test/applyUnifiedPatch.test.js';
import { run as runProgressStore } from '../test/progressStore.test.js';
import { run as runRunTeamRestart } from '../test/runTeamRestart.test.js';
import { run as runRunTeamRetry } from '../test/runTeamRetry.test.js';

async function runOne(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    console.log(`PASS ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - start;
    console.error(`FAIL ${name} (${ms}ms)`);
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  }
}

await runOne('applyUnifiedPatch.test', runApplyUnifiedPatch);
await runOne('progressStore.test', runProgressStore);
await runOne('runTeamRestart.test', runRunTeamRestart);
await runOne('runTeamRetry.test', runRunTeamRetry);

if (process.exitCode) process.exit(1);
