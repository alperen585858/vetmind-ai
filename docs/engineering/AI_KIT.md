# AI Engineering Starter Kit in VetMind

Finds product ideas and ranks them with evidence from this repository. Installed from the Starter Kit, version 0.3.0, commit `cd9e2cf`, component `intelligence` only. It changes no product file. What the files do: `.ai-kit/README.md`.

## Use
| You want | Say or run |
|---|---|
| Ideas for what to build next | "What should we build next?" or `/improve-codebase patients` |
| The ranked list | `node .ai-kit/discover.mjs` |
| The finished task for one entry | `node .ai-kit/discover.mjs prompt <id>`, then work as usual and end with `finish-batch` |
| Remove an entry for good | `node .ai-kit/discover.mjs dismiss <id> --why "..."` |
| Mark it as built | `node .ai-kit/discover.mjs done <id>` |

`discover.mjs accept` is refused for an agent, because it needs the kit's own guard. It is not needed: choose an entry by saying so.

## On and off
| Part | State | Why |
|---|---|---|
| Discovery, task writing: `improve-codebase` | on | read-only |
| `hard-question`, `weigh-options`, `plan-work`, `remember`, `evolve-skills`, `optimize` | installed, off in `skillOverrides` of `.claude/settings.json` | not proven in a real product |
| `autopilot` | off there, and `autonomy.mode` is `discovery` with an empty scope | the kit's independent review covers its run hooks only, and those are not installed here |
| The kit's guard, session hooks, auditor, `finish-batch`, `investigate`, rules, `CLAUDE.md` block | not installed | VetMind has its own; two sets would judge the same command twice |

To try a part, remove its line from `skillOverrides` in a batch of its own. `.ai-kit/` counts as a gate file: every change in it is high risk and reviewed.

Before `autonomy.mode` is raised: an independent review of the kit beyond its run hooks, one guard that enforces the run limits together with VetMind's own rules, one supervised `assisted` batch with low-risk interface entries, and the owner's yes. Without the kit's guard `autopilot start` refuses every mode that edits.

## Data
Ideas, decisions and lessons are in `.git/ai-kit-learning/` on this machine and are not committed. `privatePaths` in `.ai-kit/config.json` keeps clinical folders, DICOM files and local reports out of discovery; `memory.never` refuses records with patient, case or study identifiers. These are patterns, not understanding: never write case content into an entry. Web access is an instruction that is off, not a lock.

## Update and roll back
From a clone of the Starter Kit at the wanted commit; `update` keeps the chosen components and VetMind's `config.json`:

- Preview: `node bin/ai-kit.mjs update <VetMind folder> --dry-run`, then the same without `--dry-run`.
- Remove: `node bin/ai-kit.mjs uninstall <VetMind folder>`. It leaves `.ai-kit/config.json`, the `skillOverrides` and `.git/ai-kit-learning/`; delete those by hand. Reverting the merge commit works too.
