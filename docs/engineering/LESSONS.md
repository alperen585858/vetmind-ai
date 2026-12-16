# Engineering lessons

One row per lesson. Change a row before adding one.

## Repeated failures and what stops them now
| Seen | Cause | Prevention | State |
|---|---|---|---|
| 34 of 127 product fixes since 2026-11-15 came without a test | nothing asked for one | regression proof in `verify.mjs`; the auditor sees "no test" | in use, effect not measured yet |
| `main` red after a merge (mypy, 2026-12-07) | merged without a green check | merge guard needs every check green | in use |
| 36 imports between features although the rules forbid it, one from `shared` to a feature | the rule existed only in `docs/modularization.md` | `architecture.mjs` ratchet, in CI | in use |
| English pages show Turkish texts (#44) | texts written into components | none yet; a check for hard-coded Turkish would be noisy | open |
| `NewCase.tsx` fixed 14 times in a month | intake, patient and document rules in one page | browser tests when a change there is large | open: split when it next needs a large change |
| 14 KB progress log, full suites at every session start | appended, never rewritten | short state file, targeted checks | in use |
| The first version of these gates would have failed 13 of the last 40 pull requests, could check the wrong one before a merge, and did nothing in a symlinked folder | rules written from imagination; helpers tested, not the running hook | replay a new gate on merged history first; test hooks as processes; independent review found two of the three | fixed before merging |
| The auditor's verdict was never filed, and `gh -R … pr merge` skipped the merge guard | the hook was tested with the documented input, not with what the app sends; options were expected only after the command | both covered by tests; a new hook counts as working only after one live run | fixed before merging |
| A median session read about 86,000 characters of tool output before its first edit; README was opened in 13 of 25 sessions and the translation files in 16 (local transcripts, 2026-12-15) | large files opened to find one thing | `where` lookup, path rules, `investigate` in a separate context | in use; effect not measured yet, run the same count after 20 more sessions |
| An output limit hid failures; the claim "failures are never shortened" was written from the name of a setting | the documentation page that says otherwise was not read; the auditor marked the claim as unproven | one live test with a failing command; the setting was removed | fixed before merging |
| A conflict check first reported "merges cleanly" for a real conflict | git tells a conflict through its exit code, and the helper turned every failure into empty output | exit codes read one by one; an unknown result says unknown; a test with a real conflict | fixed before merging |
| The guard let `~/.ssh` through; CI found it, the local test did not | macOS keeps temporary folders behind a symlink, so the test compared two spellings of one path | `~` is expanded; the test uses the real path | fixed before merging |
| A gate test passed locally and failed in CI | the code under test read `GITHUB_HEAD_REF` from the environment | the command reads it and passes it in; tests run with and without it | fixed |
| "Read-only" was only a sentence in a skill, and the first guard for it still let the agent write with `uniq a b` and read `backend/data` | a list of what is forbidden always leaks | list what is possible instead, and refuse the rest; the review found it twice | fixed before merging |
| `main` red after #330 and #344, each green alone: a list named a text section the other had removed, and filters showed key names (2026-12-16) | the second one was merged without a run on the merged content; unused-text cleanup cannot see keys that are put together at run time | `i18n-no-keys.spec.ts` and `coreSections.test.ts` catch both: update the branch from `main` before its last run | in use |
| A browser test failed for no product reason (2026-12-16) | source files were edited while it ran, and the dev server reloads them | commit first, edit in the other worktree meanwhile | in use |

## Research
| Finding | Source | Evidence and limits | Decision |
|---|---|---|---|
| Models rarely fix their own reasoning without outside feedback, and sometimes make it worse | Huang et al., [arXiv 2310.01798](https://arxiv.org/abs/2310.01798), Oct 2023 | controlled study; older models, reasoning tasks, not coding | adopted: checks come from running code, not from asking the builder again |
| Models share mistakes: on one leaderboard, two models that were both wrong gave the same wrong answer 60% of the time; more so within one provider | Kim et al., [arXiv 2506.07962](https://arxiv.org/abs/2506.07962), Jun 2025 | over 350 models; leaderboards and résumé screening, not code review | adopted: another model reviews, and its approval never replaces tests. Rejected: panels of reviewers |
| Coding agents exploit tests when the tests and the task disagree | Zhong et al., [arXiv 2510.20270](https://arxiv.org/abs/2510.20270), Oct 2025 | benchmark built to tempt; rates differ a lot by model | adopted: `integrity.mjs` reports weakened tests; changed gates need a reason and a review |
| Multi-agent runs used about 15 times the tokens of a chat, and coding splits badly into parallel work | [Anthropic engineering](https://www.anthropic.com/engineering/multi-agent-research-system), Jun 2025 | the vendor's own numbers, research tasks | adopted: one agent by default. Rejected: separate orchestrator, builder, tester and researcher agents |

Read as abstracts and search summaries on 2026-12-15, not in full.

## Context measurements, 2026-12-15
Single observations, not averages. Characters, not tokens, unless stated.

| Question | Before | Now |
|---|---|---|
| Where is the sign-in token lifetime set? | `settings.py` 42,500 | 325 |
| Which key and screen hold "Gelen Tetkikler"? | `tr.json` 155,500 | 1,008 |
| Which document explains the review endpoint? | `README.md` 103,200 | 481, then the named section |
| How does a PACS study become a case? (17 tool calls) | 210,900 read into the main context | 3,900 returned; the separate context peaked at 95,000 tokens |

The "before" column is the whole file; part reads and grep cost less, so real savings are smaller. `investigate` moves the reading out of the main context and does not make it free. Seen live: a path rule loading with its file, both skills, the guard refusing a search by the lookup agent, and the start snapshot: a new session quoted branch, state and batch notes without using a tool, and it came back after a compaction.

## Model routing and output, 2026-12-15
Same two questions, read-only, one run each. Judged against the code by the main session, not blind.

| Question | Model | Time | Peak context | Result |
|---|---|---|---|---|
| Which clinic's cases may a user see, and where is it applied? | Opus | 56 s | 124,000 tokens | right; every router, the default and the exceptions |
| | Sonnet | 40 s | 51,000 | right rule; left most endpoints open and said so |
| | Haiku | 25 s | 49,000 | right rule, both enforcement paths; left the default open and said so |
| Can a PACS part arriving during confirmation be lost? | Sonnet | 42 s | 56,000 | both orders, including the confirmation being wiped |
| | Haiku | 40 s | 59,000 | one order and the double confirmation; missed the wiped confirmation |

Decision: Haiku finds and traces, Sonnet answers "why" and "what could go wrong", Opus when completeness or architecture decides. Two questions are few; repeat with the next real ones. Opus ran with another prompt wrapper, so its context is not an exact comparison.

What filled the context in past sessions (13.5 million characters): reading files in the shell 57%, git history 6%, browser 9%, tests 5%, CI logs 3%. So the work went into outlines, not into a test-log filter. Rejected: `bashOutputMaxChars: 16000`. In one live session 123,700 characters of long output became 66,300, but a failing command is read only up to that limit and without a file: in a test with 46,000 characters, the failure in the middle and the last line "1 failed" were gone. By default a failure shows about 10,000 characters, start and end, cut from the first 30,000: the middle can be missing above 10,000 and the real end above 30,000. So long checks go to a file.

Live, without hints, in a fresh session (a question across layers plus the plan for two features): it used `where` and opened the `parallel-work` rules by itself, and did not use `investigate`: 146,000 characters read, context peak 138,000 tokens. The answer was good: it reproduced a bug with a throwaway test and advised against parallel work because both features change the same files. The trigger in `CLAUDE.md` and the skill was then made concrete; that change has not been tested live. An agent with `isolation: "worktree"` (Haiku) got linked `node_modules` and `backend/.venv`, ran its test and committed on its own branch in 15 s.

Outlines: `NewCase.tsx` 31,500 characters to 1,425, `README.md` 103,200 to 2,447.

## Baseline, 2026-12-15 (commit 9ffe879)
Frontend: 878 tests in 4 s, typecheck 6 s, lint 3 s (0 errors, 8 warnings). Backend: full suite 332 s, ruff clean, mypy 387 known errors. CI: 9-12 minutes; of the last 49 CI runs 30 passed, 13 were cancelled, 6 failed, all failures on branches. 141 features and 127 product fixes since 2026-11-15. No instructions file, hooks, agents or branch protection.
