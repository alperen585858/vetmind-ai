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
| A gate test passed locally and failed in CI | the code under test read `GITHUB_HEAD_REF` from the environment | the command reads it and passes it in; tests run with and without it | fixed |
| "Read-only" was only a sentence in a skill, and the first guard for it still let the agent write with `uniq a b` and read `backend/data` | a list of what is forbidden always leaks | list what is possible instead, and refuse the rest; the review found it twice | fixed before merging |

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

## Baseline, 2026-12-15 (commit 9ffe879)
Frontend: 878 tests in 4 s, typecheck 6 s, lint 3 s (0 errors, 8 warnings). Backend: full suite 332 s, ruff clean, mypy 387 known errors. CI: 9-12 minutes; of the last 49 CI runs 30 passed, 13 were cancelled, 6 failed, all failures on branches. 141 features and 127 product fixes since 2026-11-15. No instructions file, hooks, agents or branch protection.
