---
name: optimize
description: Improves something in measured rounds until criteria fixed beforehand are met or it stops paying off - speed, size, cost, accuracy of a prompt or parser, a score. Use when "better" can be measured by a command, or judged by somebody else against fixed criteria. Not for a change that is simply right or wrong, and not without a measurement.
argument-hint: "[what to improve, and what must not get worse]"
---
Improve: $ARGUMENTS

1. **Criteria first.** `--check` commands protect what must stay true; `--score` prints the number to improve. If there is no such command, write it first and commit it apart from the improvement. `--scope` names the files that may change, `--watch "lower 5 <command>"` a number that may get at most 5 percent worse, `--repeat 5` measures a noisy score and takes the median, `--minutes` ends it in time.
2. `node .ai-kit/loop.mjs start "<goal>" --check "<command>" --score "<command>" --better lower|higher --target <number>`. This also measures the state before any change.
3. One round is one idea: say what limits the result now and why, with evidence such as a profile or the failing cases. Change only that. Then `node .ai-kit/loop.mjs round "<idea>" --because "<what limits it, and where you saw that>"`.
4. Read the verdict. `KEEP`, `REFINE` what is named, or `REJECT`: take it back before the next round. `CONTINUE`: take the reason into the next idea. `STOP`: stop. Two rounds without an improvement mean the idea of the cause is wrong, not that a third try is due.
5. The measurement is not changed during the loop. If it turns out to measure the wrong thing, `end`, fix it, and start again.
6. No command can judge it, such as a text or an interface: start with `--review`. After each round somebody who did not write it looks for what is wrong, with its place, and you enter that with `findings <file>`. One reader is enough. Answer the serious findings, not all of them.
7. `end`, then report the numbers of the first and the best round, what was tried and did not help, and what the measurement does not cover.
