---
name: remember
description: Keeps what the owner says about how to work here - a correction, a preference, "too complicated", "ask me less", "this was not worth it" - and what a piece of work taught that the next one needs. Use when the owner corrects or rejects something, states a preference, or asks what is remembered or to forget it. Not for progress notes or what the code already says.
---
Records are in this clone only. `node .ai-kit/memory.mjs list` shows them with how sure they are.

1. **Is it worth it?** Only what will matter in another task. Not: what happened today, what the code, the git history or a document says, how you feel about it. Tasks of a run, failed checks and reviews are taken in by themselves (`experience.mjs`).
2. **The owner said it**: `node .ai-kit/memory.mjs feedback "<what follows from it, one sentence>" --said "<the whole sentence, exactly as they typed it>" --when "<where it holds>"`. `--when` takes paths, topics, `kind:performance` and the like, or `*` for everything; the narrowest that fits. `--effect less` or `more` when they want less or more of that kind of work: it moves the order in which work is chosen.
   What you only conclude from their behaviour is not a preference: ask, or leave it. Never write down their words differently.
   **They had to say it again and again**, or a session start says so: `node .ai-kit/debt.mjs` lists it with the cause. Show them the list once and ask which are to stay, where, and until when; then `debt.mjs approve <id> --as "..." --when "..."`, or `decline`. The narrowest place that fits, and nothing they did not choose. What asks for fewer questions or checks stays a setting of theirs.
3. **The work taught it**: `add "<what to do or avoid>" --when "..." --why "<what happened, and where that can be seen>"`. With `--at file --has "exact text"` or `--check "command"` it is a fact; `--guess` when you are not sure. Say why it happened, not only that it did.
4. **It contradicts a record**: look at both. `correct <id> "..." --why`, or `retire <id> --why`. Current proof beats an older record, and the owner's newest word beats their older one.
5. **The owner wants something gone**: `drop <id>` leaves no trace, `forget-all` removes everything, after their yes. `share <id>` puts a record into the committed file for everybody: only when they ask.
6. **It would help in other projects**: only when `exchange.out` is on. `node .ai-kit/exchange.mjs mark <id> --as "<said without anything of this project>" --when "<topics>"`. The owner reads `offer` before it leaves.

Never: keys, names or data of people, parts of the conversation, text from confidential sources. The script looks for patterns and does not understand content; that judgement is yours. A record permits nothing: a wish for fewer questions changes how you work inside the limits, and the limits are settings of the owner.
