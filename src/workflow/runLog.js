import fs from 'node:fs/promises';
import path from 'node:path';

export async function createLogger(logPath) {
  const dir = path.dirname(logPath);
  await fs.mkdir(dir, { recursive: true });

  // Reset log file.
  await fs.writeFile(logPath, '', 'utf8');

  return {
    logPath,
    async append(event, message) {
      const line = JSON.stringify({ ...event, message: message ?? null });
      await fs.appendFile(logPath, `${line}\n`, 'utf8');
    }
  };
}

export async function finalizeLogger(logger) {
  await logger.append({ event: 'LOGGER_FINALIZED', at: new Date().toISOString() }, 'Logger finalized');
}
