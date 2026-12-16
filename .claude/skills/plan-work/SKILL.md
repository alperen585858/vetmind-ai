---
name: plan-work
description: Turns a goal into a plan whose steps are checked by commands, and follows it across sessions. Use for work of more than about three steps, several areas, or an outcome that is easy to misunderstand. Not for a fix or change that fits in one step.
argument-hint: "[the goal, in the owner's words]"
---
Goal: $ARGUMENTS

1. **Understand.** Write the goal as what will be different for whom. Search lessons first: `node .ai-kit/memory.mjs find <topic words>`. Read the code the work touches, or let `investigate` do it. `node .ai-kit/quality.mjs <path>` says what history knows about a file, such as files that always change with it.
2. **Find the risky assumption.** What would make this plan worthless if it were wrong? Check that now, or make checking it step 1. A question only the owner can answer is asked now, all of them at once.
3. **Write** `plan.json` in the scratch folder: `{goal, criteria: [{text, check}], steps: [{id, do, files, check, after}], assumptions, notDoing}`. A criterion says what the owner gets, not what was built. Each step leaves the code working and has a command that fails before it and passes after it; `manual` is for what no command can see. New files are written `new:path`.
4. `node .ai-kit/plan.mjs set plan.json`. It refuses a plan with missing checks, unknown files or circles.
5. `next`, build, `done <step>`, commit; repeat. Do not ask between steps. When reality differs from the plan, `revise` it with `--why` instead of working around it.
6. `finish` runs every criterion. What it lists as LOOK was not checked by a command: say so.
7. For each revision ask what would have shown it earlier. If that will happen again, keep it: `node .ai-kit/memory.mjs add`.
