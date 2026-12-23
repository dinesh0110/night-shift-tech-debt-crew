import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { applyUnifiedPatchAndVerify } from '../src/utils/applyUnifiedPatch.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tech-debt-night-crew-patch-'));
}

test('applyUnifiedPatchAndVerify applies a patch and reports changed files', async () => {
  process.env.OMEGA_PATCH_APPLY_MODE = 'js';

  const dir = await tmpDir();
  const aPath = path.join(dir, 'a.txt');
  await fs.writeFile(aPath, 'const MSG = "A";\n', 'utf8');

  const patch =
    [
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-const MSG = "A";',
      '+const MSG = "B";'
    ].join('\n') + '\n';

  const res = await applyUnifiedPatchAndVerify({ repoDir: dir, patch });

  assert.equal(res.changed, true);
  assert.deepEqual(res.changedFiles, ['a.txt']);

  const updated = await fs.readFile(path.join(dir, 'a.txt'), 'utf8');
  assert.ok(updated.includes('"B"'));
});

test('applyUnifiedPatchAndVerify throws on invalid patch', async () => {
  process.env.OMEGA_PATCH_APPLY_MODE = 'js';

  const dir = await tmpDir();
  const aPath = path.join(dir, 'a.txt');
  await fs.writeFile(aPath, 'const MSG = "A";\n', 'utf8');

  const badPatch =
    ['--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-NOPE', '+BLAH'].join('\n') + '\n';

  await assert.rejects(() =>
    applyUnifiedPatchAndVerify({ repoDir: dir, patch: badPatch })
  );
});
