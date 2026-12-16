# AI Engineering Starter Kit in VetMind

Finds product ideas, builds low-risk ones in bounded batches, and learns from the result. Installed from the Starter Kit, version 0.3.0, commit `cd9e2cf`, component `intelligence`. What the files do and every setting: `.ai-kit/README.md`. The owner authorized all six phases on 2026-12-16.

## Use
| You want | Say or run |
|---|---|
| Ideas for what to build next | "What should we build next?" or `/improve-codebase patients` |
| The ranked list; the finished task for one entry | `node .ai-kit/discover.mjs`; `node .ai-kit/discover.mjs prompt <id>` |
| An autonomous batch | `/autopilot 3 tasks, 60 minutes, only the PACS screens`. Confirm the start once |
| Stop it | `node .ai-kit/autopilot.mjs halt` in any terminal |
| A hard question, a decision, a larger plan, a measured improvement | `/hard-question`, `/weigh-options`, `/plan-work`, `/optimize` |
| Keep or forget something | "Remember that ..."; `node .ai-kit/memory.mjs list` |
| Better skills from experience | `/evolve-skills`. A trial and an activation ask you |

Entries and their ids exist only in the clone that found them. A finished run is a branch; `finish-batch` takes it to `main` as any other batch.

## Limits of a run
`autonomy` in `.ai-kit/config.json`: places of low risk in `src/` and `e2e/`, at most 3 tasks, 90 minutes and 400 changed lines. Sign-in, the server, gates, dependencies, pushing and GitHub are closed. VetMind calls most clinical screens (cases, reports, expert, patients, care, DICOM) medium risk, so a run does not change them; that work is done in a normal batch with the auditor, or a run in the mode `assisted` after you accepted the entry.

## How it fits together
- `.claude/hooks/ai-kit.mjs` passes each command and edit to the kit's guard, and the end of a turn to its session hook while a run is open. VetMind's own hooks judge everything as before; the stricter answer counts.
- Not installed: the kit's auditor, `finish-batch`, `investigate`, rules and `CLAUDE.md` block, because VetMind has its own. The kit's checks call `npm run verify`. `audit.required` is off in the kit only; VetMind's merge guard still demands the review.
- `.ai-kit/` is a gate: edits ask the owner, and every change is high risk.
- The kit's independent review covers its run hooks, not the rest. The hooks stop mistakes and shortcuts, not a script written to get around them.

## Data
Ideas, decisions and lessons are in `.git/ai-kit-learning/` on this machine and are not committed. `privatePaths` in `.ai-kit/config.json` keeps clinical folders, DICOM files and local reports out of discovery; `memory.never` refuses records with patient, case or study identifiers. These are patterns, not understanding: never write case content into an entry. Web access is an instruction that is off, not a lock.

## Update and roll back
From a clone of the Starter Kit at the wanted commit; `update` keeps the chosen components and VetMind's `config.json`:

- Preview: `node bin/ai-kit.mjs update <VetMind folder> --dry-run`, then the same without `--dry-run`.
- Remove: `node bin/ai-kit.mjs uninstall <VetMind folder>`. It leaves `.ai-kit/config.json`, `.claude/hooks/ai-kit.mjs` with its three entries in `.claude/settings.json`, and `.git/ai-kit-learning/`; delete those by hand, the settings entries first. Reverting the merge commit works too.
