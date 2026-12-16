---
name: weigh-options
description: Decides how to do something when the choice is expensive to change or really open - an architecture, a data format, a larger feature, a second approach after one failed. Compares ways that differ, checks what they rest on, has the favourite criticised and improved, and leaves a short decision record. Not for finding a cause (hard-question), and not for work whose way is obvious.
argument-hint: "[what is to be decided, and what must not get worse]"
---
To decide: $ARGUMENTS

`node .ai-kit/reason.mjs` keeps the record and refuses a conclusion with a hole in it. In a run of `autopilot` the decision is open already: go to 2.

1. `open "<what is to be decided>" --files a,b --effort 1-5 --impact 1-5 --risk low|medium|high`. It says how much thinking this deserves. `direct`: stop here and do it.
2. **Look at what exists first**: `node .ai-kit/where.mjs "<term>"`, the neighbouring code, the documents that name it. Most good answers are there already. Search the web only when the settings allow it and the question is one that others have solved.
3. **Options that differ in what is done, not in words.** Ask for each: can something that exists do it? Is a smaller change enough? Can something be removed instead? What happens if nothing is done? Two are often enough. If there is only one real way, say why with `only`; do not invent a loser.
4. **What has to be true.** Write the assumptions that would change the choice. Prove them with a quote or a command, now; that is cheaper than building on them. Cannot be proved: choose what can be taken back, or do less. Only the owner knows: ask once, with your recommendation.
5. `decide <file>`. Then **criticise** it, from the text of the options and the code, not from memory of why you liked it. Look for what is missing. One `advisor` agent when the script says so, with the question, the facts and the options, without your opinion.
6. `critique <file>`. `REFINE`: change or replace the approach, do not argue the objection away. `STOP`: no further round; take another option, do less, or accept the weakness in the open with `settle --why`.
7. Build what was decided. If reality differs, `open --for <id> --level advanced --why`, not a quiet change of plan.

Report: what was chosen and why in two sentences, the strongest alternative and why it lost, what nobody has proved. The ratings are your own estimates: do not present them as measurements.
