import fs from 'node:fs/promises';

const DEFAULT_PROGRESS = () => ({
  version: 1,
  triage: { completed: false, selectedIssueIds: [] },
  processed: {},
  nextIssueIndex: 0,
  run: {
    activeRunId: null,
    startedAt: null,
    completed: false,
    completedAt: null,
    restartCount: 0
  }
});

export function createProgressStore({ progressPath, logger }) {
  return {
    async loadOrInit() {
      try {
        const raw = await fs.readFile(progressPath, 'utf8');
        return JSON.parse(raw);
      } catch (e) {
        if (e && e.code !== 'ENOENT') {
          await logger.append({ event: 'PROGRESS_LOAD_FAILED', at: new Date().toISOString(), error: String(e) }, 'Progress load failed');
        }
        return DEFAULT_PROGRESS();
      }
    },
    async save(progress) {
      const tmp = `${progressPath}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(progress, null, 2), 'utf8');

      // Windows rename() does not always overwrite an existing destination.
      // Delete first so progress saving stays deterministic across runs.
      try {
        await fs.unlink(progressPath);
      } catch {
        // ignore missing
      }

      await fs.rename(tmp, progressPath);
    }
  };
}
