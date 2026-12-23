import fs from 'node:fs/promises';
import path from 'node:path';

import { execGit } from './gitExec.js';

function inferTargetFileFromIssue(issue) {
  const text = String(issue?.title ?? '') + '\n' + String(issue?.details ?? '') + '\n' + String(issue?.description ?? '');
  const t = text.toLowerCase();
  if (t.includes('readme.md') || t.includes('readme')) return 'README.md';
  if (t.includes('app.py') || t.includes('app')) return 'app.py';
  return 'README.md';
}

function normalizeUnifiedPatch(patch, { issue } = {}) {
  if (!patch || typeof patch !== 'string') {
    throw new Error('Missing unified patch string');
  }

  // 1) Normalize line endings
  let normalizedPatch = String(patch).replace(/\r\n/g, '\n');

  // 2) If the patch starts directly with @@ (ignoring leading whitespace), prepend file headers.
  //    LLM output sometimes omits ---/+++ file headers; git apply will treat this as corrupt.
  const firstNonWs = normalizedPatch.search(/\S/);
  if (firstNonWs >= 0) {
    const trimmedStart = normalizedPatch.slice(firstNonWs);
    if (trimmedStart.startsWith('@@')) {
      const targetFile = inferTargetFileFromIssue(issue);
      normalizedPatch =
        normalizedPatch.slice(0, firstNonWs) + `--- a/${targetFile}\n+++ b/${targetFile}\n` + trimmedStart;
    }
  }

  // 3) Ensure a trailing newline.
  if (!normalizedPatch.endsWith('\n')) {
    normalizedPatch += '\n';
  }

  return normalizedPatch;
}

function parseFileHeader(line) {
  // Expected: --- a/<path>
  //           +++ b/<path>
  const parts = String(line).split(' ');
  if (parts.length < 2) return null;
  const fileSpec = parts[1];
  const m = /^(a|b)\/(.*)$/.exec(fileSpec);
  if (!m) return null;
  return { side: m[1], filePath: m[2] };
}

function parseHunkHeader(line) {
  // Example: @@ -1,2 +1,2 @@
  const m = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line);
  if (!m) return null;
  const oldStart = Number(m[1]);
  const oldLen = m[2] ? Number(m[2]) : 1;
  const newStart = Number(m[3]);
  const newLen = m[4] ? Number(m[4]) : 1;
  return { oldStart, oldLen, newStart, newLen };
}

function applyHunksToLines({ originalLines, hunks }) {
  let out = [];
  let cursor = 0;

  for (const hunk of hunks) {
    // Convert hunk oldStart (1-based) to 0-based index.
    const targetIndex = Math.max(0, hunk.oldStart - 1);

    // Copy any untouched lines before this hunk.
    if (targetIndex > cursor) {
      out = out.concat(originalLines.slice(cursor, targetIndex));
      cursor = targetIndex;
    }

    // Apply each hunk line.
    for (const hl of hunk.lines) {
      const marker = hl[0];
      const content = hl.slice(1);

      if (marker === ' ') {
        const actual = originalLines[cursor];
        if (actual !== content) {
          throw new Error(`Patch context mismatch. Expected "${content}", found "${actual}"`);
        }
        out.push(content);
        cursor += 1;
      } else if (marker === '-') {
        const actual = originalLines[cursor];
        if (actual !== content) {
          // Be strict: mismatches mean patch doesn't apply as intended.
          throw new Error(`Patch delete mismatch. Expected "${content}", found "${actual}"`);
        }
        cursor += 1;
      } else if (marker === '+') {
        out.push(content);
      } else if (marker === '\\') {
        // "\\ No newline at end of file" -> ignore.
      } else {
        throw new Error(`Unknown hunk line marker: ${marker}`);
      }
    }

    // After processing a hunk, cursor should be advanced by the number of ' ' and '-' lines.
  }

  // Append trailing content.
  out = out.concat(originalLines.slice(cursor));
  return out;
}

function parseUnifiedDiff(patchText) {
  const lines = patchText.split(/\n/);
  const files = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      i += 1;
      continue;
    }

    if (line.startsWith('--- ')) {
      const oldHeader = parseFileHeader(line);
      const next = lines[i + 1];
      if (!oldHeader || !next || !next.startsWith('+++ ')) {
        throw new Error('Malformed unified diff: expected +++ header after ---');
      }
      const newHeader = parseFileHeader(next);
      if (!newHeader) {
        throw new Error('Malformed unified diff: invalid +++ header');
      }

      const filePath = newHeader.filePath;

      i += 2;
      const hunks = [];

      while (i < lines.length && !lines[i].startsWith('--- ')) {
        const l = lines[i];
        if (l.startsWith('@@')) {
          const hunkHeader = parseHunkHeader(l);
          if (!hunkHeader) throw new Error('Malformed unified diff: invalid hunk header');
          i += 1;

          const hunkLines = [];
          while (i < lines.length) {
            const hl = lines[i];
            if (hl.startsWith('@@') || hl.startsWith('--- ')) break;
            if (hl.startsWith('diff ')) break;

            // Accept empty lines as context lines only when it starts with marker; otherwise skip.
            if (hl.length === 0) {
              // Empty line in hunk body should be treated as context '+'/'-'/' ' with empty content.
              // Unified diff usually represents it as a marker plus empty string.
              i += 1;
              continue;
            }

            const marker = hl[0];
            if (marker === ' ' || marker === '-' || marker === '+') {
              hunkLines.push(hl);
              i += 1;
              continue;
            }
            if (marker === '\\') {
              // "\\ No newline at end of file"
              hunkLines.push(hl);
              i += 1;
              continue;
            }

            // Ignore non-hunk lines.
            i += 1;
          }

          hunks.push({ oldStart: hunkHeader.oldStart, oldLen: hunkHeader.oldLen, newStart: hunkHeader.newStart, newLen: hunkHeader.newLen, lines: hunkLines });
          continue;
        }

        i += 1;
      }

      files.push({ filePath, hunks });
      continue;
    }

    i += 1;
  }

  return files;
}

async function applyUnifiedPatchJs({ repoDir, patch, issue }) {
  const normalized = normalizeUnifiedPatch(patch, { issue });
  const parsed = parseUnifiedDiff(normalized);

  const changedFiles = [];

  for (const file of parsed) {
    const targetPath = path.join(repoDir, file.filePath);

    const originalRaw = await fs.readFile(targetPath, 'utf8');
    // Split to lines without retaining newline characters.
    const originalLines = originalRaw.replace(/\r\n/g, '\n').split(/\n/);
    // If file ends with newline, split produces trailing empty string; keep it consistent.

    const newLines = applyHunksToLines({ originalLines, hunks: file.hunks });

    const newRaw = newLines.join('\n');
    if (newRaw !== originalRaw.replace(/\r\n/g, '\n')) {
      await fs.writeFile(targetPath, newRaw, 'utf8');
      changedFiles.push(file.filePath);
    }
  }

  return {
    changedFiles,
    changed: changedFiles.length > 0
  };
}

export async function applyUnifiedPatchAndVerify({ repoDir, patch, issue }) {
  const normalized = normalizeUnifiedPatch(patch, { issue });

  const mode = String(process.env.OMEGA_PATCH_APPLY_MODE ?? 'git').toLowerCase();
  if (mode === 'js') {
    // In js mode we re-normalize using {issue} so header fallback behaves consistently.
    return applyUnifiedPatchJs({ repoDir, patch: normalized, issue });
  }

  // Default: try git apply (fast + strict). If it fails due to EPERM/spawn restrictions,
  // fall back to JS patch application so unit tests can still validate real modifications.
  try {
    await execGit(repoDir, 'apply', ['--check', '--recount'], normalized);
    await execGit(repoDir, 'apply', ['--recount'], normalized);

    const diffNames = await execGit(repoDir, 'diff', ['--name-only']);
    const names = String(diffNames ?? '')
      .split(/\r?\n/)
      .filter(Boolean);

    const changedFiles = names.filter(Boolean);
    if (changedFiles.length === 0) {
      return { changedFiles, changed: false };
    }
    return { changedFiles, changed: true };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (mode === 'git' && msg.includes('EPERM')) {
      return applyUnifiedPatchJs({ repoDir, patch: normalized, issue });
    }
    throw err;
  }
}
