# AI Engineering Starter Kit in VetMind

Finds product ideas, builds low-risk ones in bounded batches, and learns from the result. Installed from the Starter Kit, version 0.4.0 with the unreleased 0.5.0 work, commit `06f126a` (2026-12-23), components `intelligence` and `dashboard`. What the files do and every setting: `.ai-kit/README.md`. The owner authorized all six phases on 2026-12-16.

## Use
| You want | Say or run |
|---|---|
| Ideas for what to build next | "What should we build next?" or `/improve-codebase patients` |
| The ranked list; the finished task for one entry | `node .ai-kit/discover.mjs`; `node .ai-kit/discover.mjs prompt <id>` |
| An autonomous batch | `/improve 1h` or `/improve the PACS screens, 1h` (was `/autopilot`). Confirm the start once |
| To see what it found, did and learned | `/dashboard`: a page in Turkish or English, only on this computer; `/dashboard stop` ends it |
| What you keep repeating | `node .ai-kit/debt.mjs` |
| Whether the installation is healthy | `node .ai-kit/kit.mjs` |
| Stop it | `node .ai-kit/autopilot.mjs halt` in any terminal |
| A hard question, a decision, a larger plan, a measured improvement | `/hard-question`, `/weigh-options`, `/plan-work`, `/optimize` |
| Keep or forget something | "Remember that ..."; `node .ai-kit/memory.mjs list` |
| Better skills from experience | `/evolve-skills`. A trial and an activation ask you |

Entries and their ids exist only in the clone that found them. A finished run is a branch; `finish-batch` takes it to `main` as any other batch.

## Limits of a run
`autonomy` in `.ai-kit/config.json`: places of low risk in `src/` and `e2e/`, at most 3 tasks, 90 minutes and 400 changed lines; a run asked for by its duration grows these in proportion, up to 6 hours. Sign-in, the server, gates, dependencies, pushing and GitHub are closed. VetMind calls most clinical screens (cases, reports, expert, patients, care, DICOM) medium risk, so a run does not change them; that work is done in a normal batch with the auditor, or a run in the mode `assisted` after you accepted the entry. A redesign waits for your yes to a proposal, also in a run: `visual-design` comes before the kit's `design-interface` (an instruction in `.claude/rules/frontend.md`, not a lock).

Defaults of the kit that apply here: a run may give steps of a plan to at most 2 agents at a time in their own checkouts, small ones to `haiku` (`team`), and its `verify.mjs` does not repeat a check that passed on identical content in the last 120 minutes (`verify.reuseMinutes`). VetMind's own `npm run verify` and merge guard do not use that.

## How it fits together
- `.claude/hooks/ai-kit.mjs` passes each command, edit and start of an agent to the kit's guard, and the end of a turn to its session hook while a run is open. VetMind's own hooks judge everything as before; the stricter answer counts.
- Not installed: the kit's auditor, `finish-batch`, `investigate`, rules and `CLAUDE.md` block, because VetMind has its own; so `flow.mjs` and `intent.mjs` are there but not called by themselves. The kit's checks call `npm run verify`. `audit.required` is off in the kit only; VetMind's merge guard still demands the review.
- `.ai-kit/` is a gate: edits ask the owner, and every change is high risk.
- The kit's independent review covers its run hooks, not the rest. The hooks stop mistakes and shortcuts, not a script written to get around them.

## Data
Ideas, decisions and lessons are in `.git/ai-kit-learning/` on this machine and are not committed. `privatePaths` in `.ai-kit/config.json` keeps clinical folders, DICOM files and local reports out of discovery; `memory.never` refuses records with patient, case or study identifiers. `debt.mjs` reads what was typed in this machine's Claude Code sessions and keeps numbers and digests, no text; `"prompting": {"read": false}` turns that off. `efficiency.mjs` and the dashboard read the same records for time and reading, whatever that setting says; all of it stays on this machine. These are patterns, not understanding: never write case content into an entry. Web access is an instruction that is off, not a lock.

## Update and roll back
From a clone of the Starter Kit at the wanted commit; `update` keeps the chosen components and VetMind's `config.json`:

- Preview: `node bin/ai-kit.mjs update <VetMind folder> --dry-run`, then the same without `--dry-run`. Three files carry VetMind's own fixes and stop it as conflicts: `hooks/guard.mjs` (Windows paths), `integrity.mjs` (`fail-under`), `parallel.mjs` (uncommitted conflicts). Install the rest with `--skip-conflicts`, then merge these against the commit above.
- Check `.claude/hooks/ai-kit.mjs` after an update: it calls functions of the kit, and their arguments can change.
- Remove: `node bin/ai-kit.mjs uninstall <VetMind folder>`. It leaves `.ai-kit/config.json`, `.claude/hooks/ai-kit.mjs` with its four entries in `.claude/settings.json`, and `.git/ai-kit-learning/`; delete those by hand, the settings entries first. Reverting the merge commit works too.
