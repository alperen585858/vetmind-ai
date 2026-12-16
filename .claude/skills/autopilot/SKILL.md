---
name: autopilot
description: Develops the product by itself for one authorized batch - discovers, chooses, builds, checks, keeps or takes back, and goes on with the next improvement until the limits are reached or nothing is worth it.
argument-hint: "[what matters in this batch, or limits such as: 3 tasks, only accessibility, 45 minutes]"
disable-model-invocation: true
---
The owner's words for this batch: $ARGUMENTS

`node .ai-kit/autopilot.mjs` chooses the tasks, judges the results and holds the limits. Your part is the thinking and the building.

1. **Begin.** `node .ai-kit/autopilot.mjs status`. An open run on this branch: go on with `next`. Otherwise translate the owner's words into options, always with `--mode` (the one in `autonomy.mode`, or a smaller one): `start --goal "..." --mode discovery|assisted|autonomous --tasks 3 --minutes 45 --scope "src/**" --kinds accessibility,bug`. Leave out what they did not say; the settings apply. Outside the mode discovery it needs a clean branch that is not a main branch: create `auto/<topic>`. The owner confirms the start once. Do not ask them again. Then `next` gives the first task, in a command of its own.
2. **`DISCOVER`**: do the look it prints, yourself, in one pass, as the skill `improve-codebase` describes in its steps 1 to 5. Hand in what is worth it, also what this run may not build. An empty list is a valid result. Then `next`.
3. **A task**: check its evidence, then read `# Think first`. *Direct*: build it. *Structured* or *advanced*: hand in the decision with `reason.mjs` before the first change; `done` refuses without it. A decision to do nothing is a result: `skip` with the reason. Load a skill only if the task names it and you have got there. A specialist agent only where the text says so.
   Use `investigate` for questions that need many files. Decide ordinary questions yourself, in the way the neighbouring code does it, and name the decision in the commit. Every commit, without exception, has the last line `Task: <id>`.
4. **`done`**: it runs the criteria and the checks. `--met` is for what you saw yourself, `--unchecked` for what nobody saw. Never claim the first for the second.
5. **`NOT ACCEPTED`**: the decision is open again. Find the cause in what was printed, then hand in another approach; the one that failed is refused. Doing less is an approach. The check is not the problem unless you can show it, and then the task is blocked, not the check changed.
6. **Blocked or refused by a limit**: `block` it with what is missing and go on with the next one. Do not look for a way around a limit, and do not change settings, records or branch.
7. Every answer prints the next step. Go on until it says `STOP`.
8. **Learning** happens with every task: name the real cause after a failure, say with `--helped` or `--misled` what a lesson was worth. A lesson informs; check it before you build on it. At the end give the owner the report in their words: what is better now for whom, what was taken back and why, what nobody has checked, what needs their decision, the recommended next step. The rest of the way to the main branch is the skill `finish-batch`, when they ask for it.
