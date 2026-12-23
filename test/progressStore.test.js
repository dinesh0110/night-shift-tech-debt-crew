import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { createProgressStore } from '../src/workflow/progressStore.js';

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tech-debt-night-crew-'));
}

test('progress store persists and supports resume without redoing finished work', async () => {
  const dir = await tmpDir();
  const progressPath = path.join(dir, 'progress.json');

  const logger = {
    async append() {}
  };

  const storeA = createProgressStore({ progressPath, logger });
  const p0 = await storeA.loadOrInit();

  // Simulate triage completion.
  p0.triage.completed = true;
  p0.triage.selectedIssueIds = ['ISSUE-1', 'ISSUE-2'];
  p0.nextIssueIndex = 0;

  // Mark ISSUE-1 fixed (a finished step).
  p0.processed = p0.processed ?? {};
  p0.processed['ISSUE-1'] = { outcome: 'fixed', attempts: 1, finishedAt: new Date().toISOString() };
  p0.nextIssueIndex = 1;

  await storeA.save(p0);

  const storeB = createProgressStore({ progressPath, logger });
  const p1 = await storeB.loadOrInit();

  assert.equal(p1.triage.completed, true);
  assert.deepEqual(p1.triage.selectedIssueIds, ['ISSUE-1', 'ISSUE-2']);
  assert.equal(p1.processed['ISSUE-1'].outcome, 'fixed');
  assert.equal(p1.nextIssueIndex, 1, 'resume should start from ISSUE-2');

  await fs.rm(dir, { recursive: true, force: true });
});
