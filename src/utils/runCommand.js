import { spawn } from 'node:child_process';

export function exec(command, { cwd } = {}) {
  // Automatically quote unquoted Windows paths with spaces in git clone commands
  const safeCommand = command.replace(
    /(git\s+clone\s+\S+\s+)([a-zA-Z]:\\[^"'\r\n]+)$/i,
    '$1"$2"'
  );

  return new Promise((resolve, reject) => {
    const child = spawn(safeCommand, { cwd, shell: true, stdio: 'pipe', windowsHide: true });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));

    child.on('close', (code) => {
      if (code === 0) {
        resolve({ code, stdout, stderr });
      } else {
        reject(new Error(`Command failed (code ${code}): ${safeCommand}\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`));
      }
    });
  });
}
