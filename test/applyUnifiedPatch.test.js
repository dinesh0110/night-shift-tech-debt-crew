import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

import { applyUnifiedPatchAndVerify } from '../src/utils/applyUnifiedPatch.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tech-debt-night-crew-patch-'));
}

function run(cmd, cwd) {
  return execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8' });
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

test('applyUnifiedPatchAndVerify applies a patch and reports changed files', async () => {
  const dir = await tmpDir();
  await initGitRepo(dir, { filePath: 'a.txt', content: 'const MSG = "A";\n' });

  const patch =
    [
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-const MSG = "A";',
      '+const MSG = "B";'
    ].join('\n') + '\n';

  const res = await applyUnifiedPatchAndVerify({
    repoDir: dir,
    patch
  });

  assert.equal(res.changed, true);
  assert.deepEqual(res.changedFiles, ['a.txt']);

  const updated = await fs.readFile(path.join(dir, 'a.txt'), 'utf8');
  assert.ok(updated.includes('"B"'));
});

test('applyUnifiedPatchAndVerify throws on invalid patch', async () => {
  const dir = await tmpDir();
  await initGitRepo(dir, { filePath: 'a.txt', content: 'const MSG = "A";\n' });

  const badPatch = ['--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-NOPE', '+BLAH'].join('\n') + '\n';

  await assert.rejects(() =>
    applyUnifiedPatchAndVerify({
      repoDir: dir,
      patch: badPatch
    })
  );
});
