---
name: evolve-skills
description: Improves the way of working itself from recorded experience - writes, shortens, corrects or retires a skill, an agent's instructions or the wording of a kind of task, as a candidate with its evidence. Use when a run reports something under "The way of working", when the same kind of mistake came back in several tasks, or when asked to create, improve or review skills. Not for a single mistake (remember), and not for what a test or check can enforce.
argument-hint: "[what should go better, or nothing]"
---
Wish: $ARGUMENTS

`node .ai-kit/evolve.mjs` lists what came back often enough, and the candidates; `backlog` shows each with cause, test and result, `engine` whether improving pays, `ways` the whole, `history` earlier changes. It says it rests: stop. A candidate is loaded nowhere until the owner agrees.

1. **Choose one.** The best proved, or the one asked for. Nothing in the list and nothing asked: stop, that is a good result. Seen only in the history: `note "<what comes back>" --kind "..." --from <commits or tasks>`, after reading each of them.
2. **Read the evidence**, not only its title. What did these have in common that somebody could have noticed in time? No common cause: say so and stop. A command can notice it: write that check or test, and no text.
3. **`form <id>`** says what is known, which skills are near and what was turned down before. Prefer, in this order: remove something, correct a sentence, add a sentence to a skill that exists, a new skill.
4. **Write the draft.** Only what the reader would not do by themselves. A condition names something that can be observed. `expects` names the failure that should become rarer; `unknown` says honestly what nobody tried. Cases: one task it is for, and one that looks alike and is not.
5. **`draft <id> <file>`.** `BLOCKED` is repaired in the text with `refine`, never by making the check or the evidence look better. Read the result once as somebody who knows nothing of this: would you work differently?
6. **Compare** before you ask for anything: `node .ai-kit/experiment.mjs form --for <id>`. Five tasks like the real ones, at least one the candidate was not made from, with checks outside of the workers' folders. `plan` fixes them. Give each job of `jobs` to its own agent in its own folder, with the words of `task <n>` and no hint of a comparison, then `enter` it. Ten agents cost something: say so first, and not for a change that only makes something shorter by a line. `decide` says improved, equivalent, worse or inconclusive; do not explain the last one away.
7. **The owner decides** about `trial`, `activate` and `rollback`. Show the text, its evidence and what is not known. In a trial, runs give it to every other fitting task and count both halves.

Report which of these it is, in these words: written, form checked, on trial, evaluated (with the numbers), active. A checked form is no evidence that it helps. One change at a time; leave alone what works.
