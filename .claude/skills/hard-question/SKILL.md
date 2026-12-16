---
name: hard-question
description: Works through a question with more than one plausible answer - a cause that a first attempt missed, behaviour that contradicts the code, an architecture or data decision that is expensive to undo. Keeps rival explanations and evidence, and asks independent advisers when one view is not enough. What to do, when the facts are known, is `weigh-options`. Not for lookups, for a bug whose cause is visible, or for choices that are cheap to change later.
argument-hint: "[the question, with what is already known]"
---
Question: $ARGUMENTS

The record is kept by `node .ai-kit/case.mjs` (run it without arguments for the commands). It survives compaction and refuses a conclusion that nobody tried to disprove.

1. `open "<question>"`. State what is known apart from what is assumed. A surprising fact is checked first: it may be wrong.
2. `claim` at least two answers that would lead to different observations, each with `--predicts`. If all predictions are the same, the claims are one claim.
3. Look for the cheapest observation that tells them apart: a line of code, a log, a small script, `git log -S`. Not for what confirms the favourite. Enter each result with `evidence`, also the unwelcome ones.
4. Nothing left standing, or everything: the question is wrong or a claim is missing. Say which assumption all claims share and question that.
5. `decide` with the confidence the evidence carries. `low` is an honest answer; say what would raise it.

**More than one mind.** Only when the mistake would be expensive and step 3 did not settle it. Start two or three `advisor` agents at once, in the background, with the same facts and different assignments: the simplest explanation; the case against the leading claim; the view of another layer (data, concurrency, users). Do not tell them your opinion or each other's. Enter each answer with `view <name> <claim>`, and new claims with `--by`. Agreement counts only with separate evidence. Where they differ, do not vote: find the observation that decides. Three is the limit; more readers of the same file add cost, not independence.

Report: the answer and its confidence, the evidence with `file:line`, the strongest rival and why it lost, what was not checked.
