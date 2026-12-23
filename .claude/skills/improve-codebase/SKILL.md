---
name: improve-codebase
description: Finds by itself what is worth building, improving, simplifying or removing in this product - new features, gaps in workflows, user experience, innovation, performance, architecture, reliability - ranks it with evidence, keeps it in a backlog and writes ready-to-use tasks. Use when asked what to build, improve, clean up or do next, for ideas, or for a periodic look at the product. Not for a task that is already named.
argument-hint: "[a perspective or area, or nothing]"
allowed-tools: Bash(node .ai-kit/discover.mjs look) Bash(node .ai-kit/discover.mjs) Bash(true)
---
Asked for: $ARGUMENTS

!`node .ai-kit/discover.mjs look || true`

# Ranked list now
!`node .ai-kit/discover.mjs || true`

This changes nothing in the project. Building starts only when the owner chose an entry, or left the choice to you.

1. **Understand the product first**: read its purpose, the aims named above and one main workflow from start to end in the code. Who uses it, for what, and what do they do right before and after? What was understood before stands under *What the product is*; build on it and do not investigate it again. What is open there, answer from what you read and keep it with `context.mjs keep`. Look at the running product where you can.
2. **Look from the chosen sides**, yourself, in one pass. The questions are the work; the places are where to start. Do not stop at faults: at least ask what the product could become with what it already has: which two parts would be worth more together, which steps of the main task could disappear, what can only this product do because of its data. An agent per side is not worth its cost; use `investigate` when one question needs many files.
3. **Throw out** what would fit any project, what exists already under another name, and what only sounds impressive. Compare each with doing nothing, and ask whether removing or simplifying something would do more. Look for the cause behind several symptoms: one change there beats five beside it. Three good entries are better than ten; none is a valid result.
4. **Hand in** the rest as a list in a file in the scratch folder, with `propose`. Write title, problem, solution and `says` in the language the owner writes in and for somebody who does not read code: they decide about it. Rate honestly: 3 is a normal good improvement, 5 changes why people use the product. Say what the idea rests on with `basis`: `supported` (the project shows the need), `original` (made from parts that exist; nobody asked), `speculative` (a bet: what has to be true, and the cheapest test). Never write what users or the market want without the place where they said it. An addition, or effort 3 and more, also needs `nothing`, `success` and `mustNot`. Hand in what you dropped with `dropped` and the reason. A refusal names what to correct; do not bend a quote to get past it. `despite` is only for something that is really different or has changed.
5. **Check the top entries that scripts found**: they compare names and history and understand nothing. Wrong ones: `dismiss <id> --why "..."`. Later rankings learn from it.
6. **Tell the owner** the best three to five of the new ranking, in their words: what gets better for whom, the proof in one line or that it is a bet, effort, risk. Recommend one.
7. **For a chosen entry**: `accept <id>`, then `node .ai-kit/discover.mjs prompt <id>` prints the whole task for a separate session, unchanged. To do it here: `node .ai-kit/flow.mjs begin <id>`, which prints the same with the way to work, and `flow.mjs done` at the end.

`node .ai-kit/learn.mjs` shows failures that repeat. Find the shared cause before writing a lesson: one that only describes the symptom helps nobody. `--effect` shows lessons that did not help; those become a check or go.
