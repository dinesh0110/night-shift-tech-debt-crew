[![Quality gate](https://sonarcloud.io/api/project_badges/quality_gate?project=dinesh0110_night-shift-tech-debt-crew)](https://sonarcloud.io/summary/new_code?id=dinesh0110_night-shift-tech-debt-crew)

# Tech Debt Night Crew (Omega agent team)

Crash-safe AI agent team for automated technical debt resolution.

## Setup

1. Install Node.js 18+.
2. Install deps:
   - `npm install`
3. Copy env example:
   - `copy .env.example .env` (PowerShell) or `cp .env.example .env`
4. Configure models:
   - Edit `config/model.config.json` to switch the Ollama model.
5. Put your issues in `issues.json` (local file for now).
6. Run:
   - `npm start`

> Note: by default `ENABLE_OMEGA_CALLS=false`, so the fixer agent will validate/decide using safeguards but won’t actually edit the target repo yet (it will skip with a clear reason). The crash-safe workflow + progress persistence are fully implemented.

## What the agents do

- **Triage agent**: reads `issues.json`, selects a small set of “safe” issues.
- **Fixer agent**: fixes one issue at a time; it never completes multiple issues in a single step.

## Reliability features (required)

- Crash-safe progress stored at `runs/progress.json` after every finished step.
- Timestamped JSONL log at `runs/run-<date>.log`.
- On restart, the run resumes from the last saved step (no redo).

## Tests

- `npm test` validates progress persistence + resume behavior.
