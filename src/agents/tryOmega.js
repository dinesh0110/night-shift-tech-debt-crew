import fs from 'node:fs/promises';
import path from 'node:path';

import { createOllamaChatProvider } from '@future-agi/omega-core';
import { runAgent } from '@future-agi/omega-sdk';
import { InMemoryMemoryStore } from '@future-agi/omega-memory';

import { execGit } from '../utils/gitExec.js';
import { applyUnifiedPatchAndVerify } from '../utils/applyUnifiedPatch.js';

function isOmegaEnabled() {
  return String(process.env.ENABLE_OMEGA_CALLS ?? 'false').toLowerCase() === 'true';
}

function getOmegaTestMode() {
  return String(process.env.OMEGA_TEST_MODE ?? '').toLowerCase();
}

const OLLAMA_MODEL = 'qwen2.5-coder:14b';
const scriptedFixAttemptsByIssueId = new Map();

const MAX_REPO_CONTEXT_CHARS = 12_000;

function safeJsonParse(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: 'Invalid JSON from model' };
  }
}

function makeOllamaProvider(modelConfig, { providerId, format } = {}) {
  const baseUrl = modelConfig?.ollama?.baseUrl ?? 'http://localhost:11434';
  return createOllamaChatProvider({
    baseUrl,
    model: modelConfig?.ollama?.model ?? OLLAMA_MODEL,
    numCtx: 32768,
    id: providerId,
    format: format ? format : undefined
  });
}

function pickSmallLowRisk(issues, maxIssuesToFix) {
  const low = issues.filter((x) => String(x.risk ?? '').toLowerCase() === 'low');
  const small = low.filter((x) => {
    const details = String(x.details ?? x.description ?? '');
    return details.length <= 800;
  });
  return small.slice(0, maxIssuesToFix);
}

async function getRepoContext(targetRepoDir) {
  // Keep it small, but include exact file contents (with stable line numbering).
  // - app.py: up to 6000 chars
  // - README.md: up to 4000 chars
  // - plus a short file list for navigation
  const filesStdout = await execGit(targetRepoDir, 'ls-files', []).catch(() => '');
  const fileList = String(filesStdout)
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(0, 60);

  async function readFirstExisting(paths, maxChars) {
    for (const p of paths) {
      const full = path.join(targetRepoDir, p);
      try {
        const st = await fs.stat(full);
        if (!st.isFile()) continue;
        let raw = await fs.readFile(full, 'utf8');
        // Strip UTF-8 BOM if present.
        if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
        return raw.slice(0, maxChars);
      } catch {
        // ignore
      }
    }
    return '';
  }

  const appPy = await readFirstExisting(['app.py'], 6000);
  const readme = await readFirstExisting(['README.md', 'readme.md', 'docs/README.md'], 4000);

  const combined = {
    files: fileList,
    appPy,
    readme
  };

  return JSON.stringify(combined).slice(0, MAX_REPO_CONTEXT_CHARS);
}

export async function tryOmegaTriage({ issues, maxIssuesToFix, modelConfig }) {
  if (getOmegaTestMode() === 'scripted') {
    const picked = pickSmallLowRisk(issues, maxIssuesToFix);
    return { selectedIssueIds: picked.map((x) => x.id) };
  }

  if (!isOmegaEnabled()) {
    const picked = pickSmallLowRisk(issues, maxIssuesToFix);
    return { selectedIssueIds: picked.map((x) => x.id) };
  }

  // Validate output via schema + code validation.
  const providerId = 'ollama/triage-json';

  const format = {
    type: 'object',
    properties: {
      selectedIssueIds: {
        type: 'array',
        items: { type: 'string' }
      }
    },
    required: ['selectedIssueIds']
  };

  const provider = makeOllamaProvider(modelConfig, { providerId, format });

  const lowRiskIssues = issues
    .filter((x) => String(x.risk ?? '').toLowerCase() === 'low')
    .slice(0, 50)
    .map((x) => ({ id: x.id, title: x.title, details: x.details ?? x.description ?? '' }));

  const instructions =
    'Select up to maxIssuesToFix issue IDs from ONLY the low-risk issues provided. ' +
    'Return JSON with selectedIssueIds. Do not select any ID not listed. ' +
    'Do not exceed maxIssuesToFix.';

  const input = JSON.stringify({
    maxIssuesToFix,
    lowRiskIssues
  });

  const result = await runAgent(
    {
      name: 'Triage selector',
      instructions,
      model: provider.id,
      tools: []
    },
    `Issue candidates JSON: ${input}`,
    {
      providers: [provider],
      memory: new InMemoryMemoryStore(),
      approveTool: () => ({ approved: true })
    }
  );

  const parsed = safeJsonParse(String(result.content));
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const ids = parsed.value.selectedIssueIds;
  if (!Array.isArray(ids)) {
    throw new Error('Triage model output selectedIssueIds must be an array');
  }

  // Code-side validation: ensure each picked issue is low risk + details small.
  const allowed = pickSmallLowRisk(issues, maxIssuesToFix).map((x) => x.id);
  const unique = Array.from(new Set(ids));

  if (unique.length !== ids.length) {
    throw new Error('Triage selected duplicate issue IDs');
  }

  if (unique.length > maxIssuesToFix) {
    throw new Error('Triage selected more than maxIssuesToFix');
  }

  for (const id of unique) {
    if (!allowed.includes(id)) {
      throw new Error(`Triage selected disallowed issueId=${id}`);
    }
  }

  return { selectedIssueIds: unique };
}

export async function tryOmegaFix({ issue, target, modelConfig }) {
  const targetRepoDir = target?.repoDir ?? target;

  if (getOmegaTestMode() === 'scripted') {
    const attempt = (scriptedFixAttemptsByIssueId.get(issue.id) ?? 0) + 1;
    scriptedFixAttemptsByIssueId.set(issue.id, attempt);

    if (issue?.test?.failMode === 'alwaysFail') {
      throw new Error(`Injected failure (alwaysFail) for issueId=${issue.id}`);
    }

    if (typeof issue?.test?.failUntilAttempt === 'number' && attempt <= issue.test.failUntilAttempt) {
      throw new Error(`Injected failure for retry test (attempt ${attempt}) issueId=${issue.id}`);
    }

    if (issue?.test?.outcome === 'skipped') {
      return {
        issueId: issue.id,
        outcome: 'skipped',
        reason: String(issue?.test?.reason ?? 'Test skipped')
      };
    }

    if (issue?.test?.outcome !== 'fixed') {
      // Default scripted behavior: if a patch is provided, attempt it; otherwise skip.
      if (!issue?.test?.patch) {
        return {
          issueId: issue.id,
          outcome: 'skipped',
          reason: 'Test mode: no patch provided'
        };
      }
    }

    const patch = String(issue?.test?.patch ?? '');
    const summary = String(issue?.test?.summary ?? 'Test fix');

    const verification = await applyUnifiedPatchAndVerify({ repoDir: targetRepoDir, patch, issue });
    if (!verification.changed) {
      return {
        issueId: issue.id,
        outcome: 'skipped',
        reason: 'Test mode: patch produced no changes'
      };
    }

    return {
      issueId: issue.id,
      outcome: 'fixed',
      summary: summary.trim(),
      changedFiles: verification.changedFiles
    };
  }

  if (!isOmegaEnabled()) {
    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: 'Omega calls disabled (ENABLE_OMEGA_CALLS=false) — no patch attempted.'
    };
  }

  const providerId = 'ollama/fixer-patch-json';
  const format = {
    type: 'object',
    properties: {
      outcome: { type: 'string', enum: ['fixed', 'skipped'] },
      patch: { type: ['string', 'null'] },
      summary: { type: ['string', 'null'] },
      reason: { type: ['string', 'null'] }
    },
    required: ['outcome', 'patch', 'summary', 'reason']
  };

  const provider = makeOllamaProvider(modelConfig, { providerId, format });
  const repoContext = await getRepoContext(targetRepoDir);

  const instructions =
    'You are a code fixer. Create a minimal unified diff patch (git apply format) that fixes ONE issue. ' +
    'If you cannot safely fix it, return outcome="skipped" and explain in reason. ' +
    'If you return outcome="fixed", patch must be a valid unified diff that applies cleanly with git apply --check.';

  const lowRiskGuard = `ISSUE_RISK=${String(issue.risk ?? '').toLowerCase()}`;

  const input = JSON.stringify({
    issue,
    repoContext,
    required: {
      perStep: 'one issue only'
    }
  });

  const result = await runAgent(
    {
      name: 'Fixer patcher',
      instructions,
      model: provider.id,
      tools: []
    },
    `${lowRiskGuard}\n${input}`,
    {
      providers: [provider],
      memory: new InMemoryMemoryStore(),
      approveTool: () => ({ approved: true })
    }
  );

  const parsed = safeJsonParse(String(result.content));
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const out = parsed.value;
  if (!out || typeof out !== 'object') throw new Error('Fixer output missing');

  if (out.outcome === 'skipped') {
    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: String(out.reason ?? 'Model skipped without reason')
    };
  }

  if (out.outcome !== 'fixed') {
    throw new Error(`Unknown fixer outcome=${String(out.outcome)}`);
  }

  const patch = out.patch;
  const summary = String(out.summary ?? '').trim();
  if (!patch || typeof patch !== 'string') {
    throw new Error('Fixer claimed fixed but patch is missing/not a string');
  }
  if (!summary) {
    throw new Error('Fixer claimed fixed but summary is empty');
  }

  // Apply + verify.
  const verification = await applyUnifiedPatchAndVerify({ repoDir: targetRepoDir, patch, issue });
  if (!verification.changed) {
    return {
      issueId: issue.id,
      outcome: 'skipped',
      reason: 'Patch applied but produced no repository changes'
    };
  }

  return {
    issueId: issue.id,
    outcome: 'fixed',
    summary: summary.trim(),
    changedFiles: verification.changedFiles
  };
}
