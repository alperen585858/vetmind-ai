# AI kit in this repository

Installed by the AI Engineering Starter Kit. `config.json` is yours. The other files in this folder come from the kit: an update replaces them, except those you changed.

| Step | Enforced by |
|---|---|
| Run the checks a change needs | `node .ai-kit/verify.mjs`: picks checks from the diff and files a receipt for exactly this content; the `Stop` hook returns unverified work once |
| Quick checks inside a batch | `node .ai-kit/verify.mjs --quick`: never counts as verified |
| Regression proof | `verify.mjs` runs the changed tests on the old code; on a `fix/` branch, tests that also pass without the fix fail the run |
| Documentation | `node .ai-kit/docs.mjs`: fails on new false statements, and on a documented change without an update or a `Docs-impact: none - <why>` line |
| Weakened checks and secrets | `node .ai-kit/integrity.mjs`: secrets always fail; weakened tests fail in CI without a `Gate-change: <why>` line |
| Independent review | `auditor` agent, read-only; the `SubagentStop` hook files its verdict for the fingerprint it names |
| Merge | `guard.mjs` lets `gh pr merge <number>` through only with green checks and an approval of exactly this content |
| Context | start summary from git and the progress file; `node .ai-kit/where.mjs <term or file path>`; the `investigate` skill reads in a separate context; rules load with their `paths:` |
| Long output | `node .ai-kit/run.mjs <command>` keeps everything in a file only you can read and prints the exit code, the failing lines and the end. The guard judges the command behind it. `verify.mjs` does the same for a failed check |
| Worktrees | hooks judge the checkout named in their input; a verdict counts while some checkout holds exactly the reviewed content; `node .ai-kit/parallel.mjs [paths]` shows shared files and merge conflicts; `--json` for programs |

**Fingerprint**: a hash of every changed code file against `base`. Committing does not change it; editing one line does, and that voids the checks and the review. Receipts are inside `.git`, on this machine only.

## config.json
A list here replaces the default list. An unknown name or a wrong type is an error. Patterns are globs (`**`, `*`, `?`, `{a,b}`) from the top folder.

| Setting | Meaning | Default |
|---|---|---|
| `base` | what changes are compared with | `origin/main` |
| `progressFile` | notes shown at session start | `PROGRESS.md` |
| `checks` | `{name, run, when, cwd, env, quick, minRisk}`: run `run` when a changed file matches `when`. `quick`: also between steps. `minRisk`: `"medium"` or `"high"`, for slow checks | detected at installation |
| `changedTests` | `{match, run, cwd}`: command for changed tests, with `{files}` | detected at installation |
| `proofLinks` | folders linked into the temporary checkout of the regression proof, and into new worktrees with the component `worktree-links` | `node_modules` |
| `code.ignore`, `code.always` | files that cannot change behaviour; exceptions to that | documents and images; `requirements*.txt` |
| `tests` | more test file patterns | usual names are known |
| `risk.high`, `risk.medium` | patterns for the risk level | migrations, Docker; none |
| `risk.access` | who may see or do what: high risk, and the owner confirms the merge | none |
| `risk.gate` | more files that change what "passed" means | CI, `.ai-kit`, `.claude`, `CLAUDE.md` are always included |
| `risk.smallChangeLines` | more changed lines than this is medium risk | 80 |
| `audit.required` | medium and high risk need the auditor | `true` |
| `privatePaths` | never committed, never opened by the lookup agent, asked about before an edit. `.env`, keys and SQLite files always count | none |
| `guard.deny`, `guard.ask` | `{pattern, reason}`: regular expression on the whole command | none |
| `guard.mainBranches` | branches that change only through a pull request | `main`, `master` |
| `guard.lookupAgent` | agent type limited to looking things up; `null` turns that off | `Explore` |
| `guard.requireCi` | a pull request without any CI check cannot be merged | `true` |
| `guard.migrations`, `guard.safeToDelete` | files searched for dropped tables or columns before a merge; folders that may be deleted without asking | migration folders; build folders |
| `docs.records` | documents that describe one moment and are not checked | changelog, `.github`, the folder `archive` in `docs` |
| `docs.impact` | `{when, update, what}`: a change in `when` needs one of the documents in `update` | none |
| `docs.settings` | `{pattern, code, documentedIn}`: settings the code reads must be documented, and the reverse | off |
| `docs.changelog` | file that needs a line for a `feat` change | off |
| `docs.alwaysLoadedLimit` | characters allowed in `CLAUDE.md` | 4500 |
| `where.text`, `where.locale` | JSON translation files; language for lower case | none; `en` |
| `hygiene.ignore`, `hygiene.largeFile` | files the scan leaves out; lines from which a file is reported as large | none; 800 |
| `memory.file`, `memory.days` | file for shared lessons; days after which a record has to be confirmed again | `LESSONS.md`; 180 |
| `memory.limit`, `memory.maxChars` | records one task is given, and their length together | 5; 1600 |
| `memory.max` | records kept in this clone; the least certain and least used go first | 200 |
| `memory.never` | regular expressions for what must not be remembered, such as names of customers | numbers next to words for patients |
| `discovery.goals` | what you want from the product, in sentences; entries can name the one they serve | none |
| `discovery.perspectives`, `discovery.always`, `discovery.never` | how many sides one look takes; sides that always or never take part: `product`, `experience`, `innovation`, `architecture`, `performance`, `reliability`, `simplification` | 3; none; none |
| `discovery.weights` | what counts how much in the ranking: `value`, `impact`, `technical`, `innovation` | 0.35, 0.3, 0.2, 0.15 |
| `discovery.web` | the agent may look at other products on the internet. An instruction, not a lock | `false` |
| `autonomy.mode` | the most a run of `autopilot` may do: `discovery`, `assisted`, `autonomous` | `discovery` |
| `autonomy.scope`, `autonomy.protect` | patterns a run may change; patterns it never changes | everything; none |
| `autonomy.kinds` | permitted kinds, as `discover.mjs` prints them, or `"*"`. Add `new feature`, `missing functionality`, `innovation`, `automation` or `architecture` to allow them without a yes for each | repairs, user experience, performance, simplification |
| `autonomy.maxRisk`, `autonomy.maxEffort`, `autonomy.minScore` | `low` or `medium`; larger work (1 to 5) and less valuable entries are left to you | `low`; 3; 8 |
| `autonomy.maxTasks`, `maxMinutes`, `maxLines`, `maxAttempts`, `maxFailures`, `maxLooks` | kept tasks, time, changed lines without tests, tries per task, failed tasks in a row, looks without a result | 5, 90, 400, 2, 3, 2 |
| `autonomy.maxSteps` | commands and edits of one run | 500 |
| `autonomy.maxSessionMinutes` | longest run that may be asked for by its duration; tasks, lines and commands then grow in proportion to `maxMinutes` | 360 |
| `reasoning.maxRounds`, `reasoning.maxAdvisers` | rounds of criticism for one decision; `advisor` agents it may suggest, 0 for none | 2, 2 |
| `reasoning.maxSkills`, `reasoning.maxSkillChars` | skills named for one task, and the room they may take together | 3, 7000 |
| `team.maxAgents`, `team.minGain`, `team.worth` | agents at the same time beside the session, 0 for always alone; share of the time that has to be saved; percent more tokens that one percent less time may cost, by the `urgency` of the plan (`low` 0, `normal` 1, `high` 2) |
| `team.maxCalls`, `team.maxRetries`, `team.maxMinutes` | agents started for one plan or run; further agents for a step that failed; minutes after which a step is reported as late | 8; 1; 30 |
| `team.maxTokens` | no more agents after this many tokens. Counts only what was entered with `collect --tokens`; 0 for no limit | 0 |
| `team.maxBriefChars` | size of the words for one agent | 7000 |
| `team.models.light` | model named for small, low-risk steps with a check; `null` for never | `haiku` |
| `exchange.out`, `exchange.in`, `exchange.names` | may lessons leave for, or come in from, other projects, and more words that would say whose project this is, such as customers | `false`, `false`, `[]` |
| `roadmap.tasks`, `roadmap.days`, `roadmap.failures` | what one objective may use before the owner is asked; failures are those in a row | 20, 30, 3 |
| `verify.parallel`, `verify.reuseMinutes` | checks at the same time, and how long a passed check counts for content that is identical in every file (0: never) | 1, 120 |
| `context.maxChars`, `context.maxFiles`, `context.maxAnswers` | size of one reading list in characters and files, and how many answers are kept for later | 40000, 8, 100 |
| `prompting.read`, `prompting.times`, `prompting.days` | may `debt.mjs` read what a person wrote in the session records of this machine; how often something is said before it counts as repeated; how far back it reads | `true`, 3, 60 |
| `interface.browser`, `interface.widths` | path of a Chrome, Chromium or Edge (`null` looks for an installed one), and the widths a page is looked at | `null`, `[375, 1280]` |
| `evaluation.maxMistakes`, `evaluation.maxMinutes` | deliberate mistakes tried by one `evaluate.mjs probe`, and how long it may take | 12, 3 |
| `evolution.minTasks`, `evolution.perRun` | separate tasks before a change of the way of working is proposed; proposals at the end of a run | 3, 2 |
| `evolution.minTrials` | tasks finished with a version on trial, and as many without it, before it counts as evaluated | 3 |
| `evolution.maxChars`, `evolution.max` | size of a generated skill; candidates kept | 3000, 60 |
| `evolution.open`, `evolution.rest` | candidates that wait or are tried at the same time; finished tasks without a new attempt after three in a row brought nothing | 3, 10 |
| `evolution.allow` | what may be tried, kept and taken back without asking you: `{"context.maxFiles": [4, 14], "memory.limit": [2, 8], "lessons": true}`. Counts once it is merged | nothing |
| `experiments.priorities` | weight from 0 to 10 of single measures, such as `{"minutes": 4}`; 0 leaves one out. `correct`, `accepted` and `asked` can never be paid with | see `compare.mjs` |
| `experiments.maxChance`, `experiments.minPairs` | how often a difference may be chance before it counts; tasks on both sides before "equivalent" is said | 0.1, 5 |
| `experiments.maxRuns`, `experiments.maxRounds`, `experiments.maxMinutes` | jobs, rounds and minutes of one experiment | 24, 3, 120 |

## Learning and planning
Each script explains its commands in its first lines.

| Script | Use |
|---|---|
| `intent.mjs` | what a short sentence is about: `"<the owner's words>"`; `was <id>` with `right`, `partly` or `wrong`; `measure` |
| `flow.mjs` | the way through all of these for one piece of work: `begin`, `draft`, `failed`, `done`, `drop`; without a command, what is open here and the one next step |
| `discover.mjs` | `look`: what the project is and from which sides to look at it; `propose`: checks ideas and adds them; ranked list; `prompt <id>` and `next` write the task; `accept`, `done`, `dismiss`, `defer`, `prefer`; `worth`: what came of finished improvements, asked again after two weeks, by the next look; `backlog`; `export` and `import <file>` carry it to another clone, without its yes. `perspectives.mjs` and `backlog.mjs` are its parts |
| `hygiene.mjs`, `quality.mjs`, `learn.mjs` | dead and doubled code; hotspots and how the checks do; failures that repeat |
| `memory.mjs` | what was learned: `find`, `show`, `list`, `add`, `feedback`, `confirm`, `correct`, `retire`, `drop`, `share`, `export`, `import`, `check`, `forget-all` |
| `experience.mjs` | takes records out of the history and shows failures that come back; `skills`: what could become a skill, as data; `effect`: what became of tasks that were given lessons |
| `research.mjs` | what the way of working can do by its records, where it falls short, and a comparison of two versions by a protected measure: (none), `self`, `gaps`, `ask`, `plan`, `try`, `settle`, `close`, `drop`, `lineage`, `trust` |
| `evolve.mjs` | turns what came back into a candidate for a better skill, instruction or wording: (none), `backlog`, `engine`, `review`, `note`, `form`, `draft`, `refine`, `check`, `trial`, `activate`, `rollback`, `reject`, `show`, `export`, `result` |
| `experiment.mjs` | the same tasks with and without a change: `form`, `plan`, `jobs`, `task`, `enter`, `review`, `show`, `refine`, `decide`; `methods`: which way went well for which kind of task |
| `context.mjs` | what to read for a task, and what was found out before: `"<the task>"`, `keep`, `known`, `forget`, `map`, `check` |
| `roadmap.mjs` | one objective over several branches and sessions: (none), `draft`, `set`, `next`, `review`, `reached`, `revise`, `agree`, `extend`, `finish`, `stop`, `history` |
| `exchange.mjs` | lessons from one project to another, off until you turn it on: (none), `mark`, `unmark`, `offer`, `give`, `weigh`, `take`, `back` |
| `kit.mjs` | the kit about itself: (none) what is broken here and how to repair it, `can` what you can ask for, `advise` settings the records speak for; changes nothing |
| `debt.mjs`, with `prompts.mjs` | what the owner has to say again and again: (none), `show`, `approve`, `decline`, `scope`, `join`, `effect` |
| `efficiency.mjs` | where time and reading go, and what of it bought nothing: (none), `sessions`, `stalled` |
| `evaluate.mjs` | what got better, how that was measured, how far to trust it and what nobody knows: (none), `probe`, `criteria`, `trust`, `judged`, `hold`, `trend` |
| `interface.mjs` | what people really see: (none), `identity`, `look`, `measure`, `enter`, `compare`, `blind`, `judged`, `unseen` |
| `browser.mjs` | opens a page of this machine in an installed browser, for `interface.mjs look`; no command of its own |
| `compare.mjs` | weighs several measures into improved, equivalent, worse or inconclusive. No command of its own |
| `skills.mjs` | which installed skills serve one task, and where two of them say the opposite or the same. No command of its own |
| `case.mjs`, `loop.mjs`, `plan.mjs` | hard question, measured improvement, checked plan |
| `team.mjs`, `roles.mjs` | whether agents help with this plan, who gets what, and joining it: `size`, `next`, `hand`, `collect`, `cancel`, `status`, `record` |
| `reason.mjs` | how much thinking a task deserves; options, assumptions, criticism and the decision: `open`, `ask`, `view`, `decide`, `critique`, `settle`, `show`, `list` |
| `autopilot.mjs`, `limits.mjs`, `time.mjs` | the development cycle within `autonomy`, also for a number of hours; `status`, and `pause` or `halt` from any terminal |

They keep their records in `.git/ai-kit-learning`, shared by all worktrees of this clone. Check commands written into a plan or loop pass the command guard first.

### How an opportunity gets on the list
Scripts find what can be counted. An agent finds the rest, with the skill `improve-codebase`, and hands it in. `propose` refuses an entry that
- quotes nothing from this project, or quotes what is not there;
- says something is missing that the code has, or adds something without naming a smaller way;
- repeats an entry that is open, done or rejected, also in other words;
- has no acceptance criterion that a command or a person can check;
- says what users or the market want and quotes no document where they say it;
- is `speculative` without what has to be true and the cheapest test, or `original` without the parts it connects.

`basis` is shown with each entry: *supported* (the project shows the need), *original* (made from what exists; nobody asked), *speculative* (a bet: half the weight, and a run never builds it without your yes).

The rank grows with the square of the gain and falls gently with effort, so a large improvement beats several trifles. Proof is counted by the script. An equal gain ranks higher when it comes from less code. An entry whose proof is no longer true leaves the list by itself.

Programs read `node .ai-kit/discover.mjs next --json`: a list of tasks with `version`, `id`, `risk`, `needsOwner`, `acceptance` (`check` is a command), `constraints`, `verification` and the finished `prompt`. `needsOwner` is true for high risk and for everything that adds a function, until the entry is accepted. Reading a task changes nothing; `done` and `dismiss` report the result back.

### What a short sentence means
`intent.mjs "<the owner's words>"` reads English and Turkish, also Turkish typed without its own letters. The session understands the language and knows the conversation; the script adds what only the records know:

- **Which wishes** the sentence holds, in order, and for each the way that exists already: `flow.mjs begin`, a skill, or going on with open work. It plans nothing itself.
- **What "it" is**: open work of this and other branches, ideas of the backlog, what was finished in the last two weeks.
- **Whether to ask**: only if nothing or more than one thing fits. Who has said that they want fewer questions gets the latest thing that fits, named; never for deleting, undoing or finishing.
- **What was not allowed.** Only an order names a push, a merge, publishing, deleting, sending or paying: "merge it" does, "finish the merge dialog" does not. Neither a guess nor anything learned adds one, and a named one still passes the guard and the checks.

A wrong guess: `was <id> wrong --meant simplify` counts it. It changes later answers only as a wish in `memory.mjs feedback '"nicer" means simplify' --said "..."`, and only if the guard heard the owner say it. `measure` counts messages per finished piece of work, questions and wrong guesses, from the records and from the sessions Claude Code keeps of this folder. The words of a sentence are not kept.

It knows words, not meaning: what it does not recognise it calls a guess.

### One way through
Everyday work and the tasks of a run take the same way. `flow.mjs begin "<the task>" --files a,b`, or the id of a backlog entry, answers in one go what the other scripts know:

| Asked | From | Leads to |
|---|---|---|
| what was learned here, and what failed here before | `memory.mjs`, `experience.mjs` | the lessons that fit, at most `memory.limit` |
| how much thinking it deserves | `reason.mjs` | nothing for small work; a decision; independent proposals where a mistake is expensive |
| does it have to be measured | the kind `performance` | `loop.mjs` |
| does it have parts | size and places | `draft`, then `plan.mjs`, which weighs time against tokens before it names an agent |
| which skill helps | `skills.mjs` | one that leads |

Most work gets one line: do it. `done` refuses while a decision, plan, loop or agent begun for it is still open, when the last measurement found no gain, and when nothing was checked on this content. `verify.mjs --quick` is enough for it; a full run that no check covers completely is too, and `done` says so; the full checks and the review stay at the end of the batch. Then the outcome goes to the same record as the tasks of a run (`attempts.jsonl`, there with `by: "session"`), with what the plan, the agents and the measurement came to, and `experience.mjs` learns from it at once.

A session start and `flow.mjs` without a command name what is open, the innermost first, and one next step.

What the script cannot see: work that nobody begins with it, whether the named files are all of them, and how long somebody was away: minutes are from beginning to end. It judges and permits nothing.

### An objective over several sessions
A plan belongs to one branch. `roadmap.mjs` stands above it: an objective with its proof and its budget, milestones with what each rests on, and their tasks. It is no second list of work. A task is done when `flow.mjs`, a run or the backlog says so, a milestone when its criteria pass. Only the next milestone needs tasks; the far ones are cut when the last one has taught something.

- `next` gives the task that could overturn the plan first, then the one most others wait for, with the `flow.mjs begin ... --for 1.2` that joins the two.
- `review` runs the checks: what is reached, what passed before and does not any more, which assumption is no longer true, which tasks are not needed, and whether four tasks were finished without the goal moving.
- It stops at the budget, after failures in a row, and where a milestone rests on something untrue, until it is revised. `revise` is free as long as the proof of the objective does not get weaker and the budget not larger; for that `agree` and `extend` ask the owner, and so does `stop`. Milestones are steps on the way: how they are judged may change, and is named when it does. Used tasks stay used when they are taken out of the plan. Failures are forgotten once, for another way; after that only a success or the owner clears them.
- Every session starts with one line about it. A run of `autopilot` prefers entries the present milestone waits for, and can neither extend nor end the objective.

One objective at a time in a clone. It lives in `.git`, so another machine does not see it.

### What to read, and what is known already
`context.mjs "<the task>"` ranks the files by the words of the task, by who imports whom and by what changed together, names the lines worth opening, the tests, the documents and who else relies on them, and stops at a budget. What did not fit is named. `flow.mjs begin` prints it. It compares words and understands nothing: a file that is not named after what it does is missed. No service and no model; what is kept about each file is stored by content, so only new contents are read.

`keep` stores the conclusion of a longer search with the lines it rests on. It comes back in `where.mjs`, in the reading list and in `known`. When a cited line changes, the answer is outdated and no longer handed on; when only the rest of the file changed, it says so. Lines that moved are recognised only if their words stand in the file once. Two answers that say the opposite are both shown as contradicted. This is for how the code works; rules and experience belong into `memory.mjs`.

`check` measures the list: each past commit is a task, its subject the question, the files it changed the answer, and the tree is the one before it. Beside it stands the simplest guess, the files that change most. `flow.mjs done` adds how many of the files a real task changed had been on its list. `map` shows the parts of the repository, what most depends on and which files import each other.

### Time that buys nothing
`verify.mjs` does not run a check again that passed within `verify.reuseMinutes` when everything it can see is the same: tracked, untracked and ignored files, also built output, by content; the installed packages by the record of the package manager, not by their content; and the environment. What cannot be read counts as changed. A check that writes into the folder is taken over only once its output stays the same, and with more than 64 MB of ignored files nothing is. It says `SAME` and when it passed. Failures are never taken over, nothing is at high risk, and not with `--full` or `--fresh`. A check that depends on something outside of the folder, such as a database, a service or the date, gets `"reuse": false`. With `verify.parallel` above 1 checks run side by side; one with `"alone": true` never does. A failure stops what has not begun.

`efficiency.mjs` reads what was recorded anyway: how long the checks took, how much had passed before a failure was seen, what lies unfinished. `sessions` reads the records Claude Code keeps of this folder and splits their time into model, tools and waiting for somebody; it names files read again unchanged, commands repeated with the same answer, very large answers, looking whether something is finished, and agents asked the same. It prints numbers, file names and which program ran, never its arguments, and stores nothing. The format of those records belongs to Claude Code and can change; then the numbers go missing. No proposal of it is to leave a check out.

### How good the evidence is
A green check says little until it was seen to turn red for wrong code. `evaluate.mjs` looks at the evidence itself:

| Command | Answers |
|---|---|
| (none) | correctness, code quality, use for people, user experience, upkeep, speed, reliability: each *measured*, *judged by somebody*, or *not known*. Never added up to one number, which would hide what is missing |
| `probe` | puts small mistakes into the changed lines, one at a time in a temporary checkout, and names those the checks do not notice. Checks that fail without a mistake teach nothing, and it says so |
| `criteria` | criteria that cannot fail, that were true before the work, and what this kind of work needs and nobody asked |
| `trust <file>` | false alarms and misses of a check or a reader, on cases with a known answer, and how large both could still be with so few cases |
| `judged <file>` | keeps what somebody found who did not write it, for exactly this content |
| `hold` | measures the gains of earlier loops again: still there, partly gone, gone |
| `trend` | the latest tasks and checks against the ones before: a sign where to look, not a cause |

Evidence counts for the content it was found on and no other. `plan.mjs set` names checks that pass for a wrong result too, `propose` refuses a criterion whose command always passes, `experiment.mjs` refuses checks that accept a folder named under `wrong`, and `flow.mjs done` repeats what the checks did not notice. An open mistake does not block `done`: some make no difference, and only a reader can tell.

### Work that people see
How a screen looks cannot be told from its code. The skill `design-interface` goes from the running page to its problems, two or three directions, the change, and the page again; `interface.mjs` keeps what was seen:

- `look <address> --view <name>` opens the page in an installed browser with an empty profile and without a window, at the width of a phone and of a desk. It names what can be measured: wider than the window, controls that are covered, nameless or tiny, fields without a label, weak contrast, text cut off, headings out of order, and errors the page reports. A page the server answers with an error, or one that leads to another machine, is no look. Only addresses of this machine and files of this project. A page behind a sign-in: run the text of `measure` in the browser you have, then `enter`.
- `compare` says what was repaired, what is new and what stayed, and how many kinds of sizes, colours and distances there are. It fails when something serious is new.
- `blind <view>` gives both pictures to a reader without saying which is new. The older one may win.
- `identity` lists the colours, fonts and sizes a change should keep.

`flow.mjs done` does not close work of a kind that shows or adds something, or of no named kind, when it changed files people see, before somebody looked at exactly this content, or said with `unseen --why` that it could not be done. An idea in the backlog may rest on what was seen: `{"seen": "home@375", "has": "..."}`. Numbers find what is broken and not what is good, and no script here is a user or a screen reader. Pictures stay in `.git/ai-kit-learning/pictures`; they show what the page showed, so use test data.

Other design skills, such as `frontend-design`, Impeccable, UI UX Pro Max or Taste Skill, are not part of the kit. One of them can be installed beside it for the direction of a new look; what is measured and the identity of the project count more.

### A development batch
`/improve 3 tasks, only accessibility` starts one. You confirm the start once; the question shows the limits. Then, until a limit is reached or nothing is worth it:

choose → assess → decide the approach, where it is worth it → build → `done` judges → keep, rethink or take back → record → next, or look for new opportunities

| Mode | Does |
|---|---|
| `discovery` | looks, ranks and writes tasks; every edit in the project is refused |
| `assisted` | builds only entries you accepted before the start |
| `autonomous` | builds what is inside scope, kinds, risk and size |

**For some hours**: `/improve Improve the user interface for 3 hours`. Length, goal and the side to begin with come from the sentence. It needs `"autonomy": {"mode": "autonomous"}` once; the question before the start names every limit, and that one yes covers everything inside of them. Nothing inside a run asks again: what would need a yes is refused, written down under "Waits for you", and the next task follows.

- **Time** is work: pauses (`pause`, `resume`, from any terminal) and silences of more than 15 minutes do not count. A tenth, at most 30 minutes, belongs to the closing. A task is begun only if it fits into the rest; how long tasks take is learned from how long they took here. One that takes three times as long as expected is put aside.
- **It ends early** when nothing worthwhile is left. Time that is left is no reason to go on.
- **"Improve your own way of working for 2 hours"** changes no file: it writes at most `evolution.perRun` candidates that separate tasks speak for, for you to try.
- **Without you**: the run lives in the session. The computer has to stay awake (`--awake`, on a Mac) and the app open; after an interruption `/improve` goes on where it stopped. A permission prompt of Claude Code itself, for a tool you never allowed, still waits for you: allow the usual commands beforehand. Where the program `claude` is installed, a run you started in a terminal can go on without a window, `claude -p "/improve"`; that way was not tested.

- **Kept** only when the work is committed with `Task: <id>`, stays inside the limits, changes no dependency, weakens no check, meets its criteria and passes `verify.mjs`. A criterion whose command passed before the work began proves nothing and needs a statement; statements are listed in the report as not proven.
- **Work beside the task** is found: a commit without the line `Task: <id>` has to be given one, or be named as somebody else's with `--foreign`; then the report lists it, with a note where the run was not allowed to go.
- **Taken back** by a reversing commit, only the commits of that task. Uncommitted work is kept under `refs/ai-kit/tried/<id>` first. Changes of other people stay.
- **The next choice** uses the run so far: no entry twice, less where something just failed, another perspective after each kept task, more for the goal. Failed approaches are shown to whoever tries the same place later.
- **Closed in every mode**: gates, `.ai-kit/`, `.claude/`, `CLAUDE.md`, private files; pushing, GitHub, publishing, dependencies, another branch or worktree. In the mode `autonomous` also everything of high risk. A command the guard would ask about is refused during a run, and the task is blocked.

| Goes on by itself | Because of |
|---|---|
| from task to task, in one turn | every answer of the script contains the next task: an instruction the agent follows |
| when the agent ends its turn too early | the `Stop` hook, while the state of the run still changes |
| after a compaction | the `SessionStart` hook names the open run |
| after the session was closed | nothing starts by itself. Open a session and type `/improve`; state and time limit are still there. More than 15 minutes without a command or edit do not count as work. A day after the start the yes has run out |

State is in `.git/ai-kit-learning`: `autopilot.json` (the run), `autopilot-last.json` (the last report), `attempts.jsonl` (what was tried and how it ended), `reasoning.json` (the last 60 decisions), `reasoned.jsonl` (how they came about, in numbers).

### A page that shows it
`/dashboard`, or `node .ai-kit/dashboard.mjs open`, opens a page for this project. `status` says whether the server runs, `stop` ends it, `data <part>` prints what the page is told.

- **One server for all projects**, on 127.0.0.1 only. `open` starts it if none runs and adds the project. Each project answers through its own scripts, so different versions of the kit live side by side, and the page keeps no data of its own. It ends an hour after the last look; a visible page counts as looking.
- **Who may look**: the browser that was opened by the command. The address carries a ticket that works once; the key it is exchanged for stays in that tab, and in a file only your user can read. Pages on the internet and other names for this address are refused. A program that runs as you can read that file, as it can read the records themselves.
- **Five pages, in English and Turkish.** Home: say in a sentence what you want, and see what it is taken for and what that does not allow; or let it work by itself, for how long and how far; and see what it is doing. Discoveries: what it found, why it matters, how sure that is, and what became of it; one view for the product, one for the way the AI works. Work history: what changed, with pictures from before and after where they were taken. Learning: what it keeps in mind, and what it changed in its own way of working. Settings: what it may do, the language, and under "Advanced" every detailed page: tasks, agents, experiments, skills, memory, measurements, capabilities, all settings. The page starts in the language of the browser. What the AI wrote down stays in the language it was written in.
- **What it can do**: pause and stop an autonomous session, and turn a discovery down, put it off, or put it last, through `autopilot.mjs` and `discover.mjs`. All of that holds work back. It cannot start or resume a session, say yes to a discovery, put one first, activate a skill or change a setting: it prints the sentence for that, and the usual question comes where you type it.
- **What it shows**: records of the kit, without what looks like a secret and without your home folder. No log and no file content. Tokens and times of sessions come from the app's own records, whose format is not documented.
- "In use" for a capability means that this project has records of it. An effect is named only where records show one.

Without it: `update --without dashboard`.

### Whether an idea deserves its hours
Applied to every look and every task from the list, without being asked for.

| Part | Checked by a script | Left to whoever thinks |
|---|---|---|
| What the product is: purpose, main journey, hidden abilities, real limits, doubtful decisions, the one lever | asked once, kept with its lines, asked again when they changed | the answers |
| An addition, or effort 3 and more | says what happens if nothing is done, what will show that it was worth it, and what must not happen; is not worth less than it costs by its own ratings | whether the ratings are honest |
| What fits any product (a dashboard, dark mode, "improve the UI") | two quoted places or a written aim | whether they show the need |
| Findings from elsewhere, with `discovery.web` | `verified` only with an address; otherwise `inferred`, `idea` or `market guess` | reading the source |
| Dropped ideas | one of eight reasons; not brought again; no answer of yours | - |
| Ways of thinking | at most three questions, chosen from what is known about the task; none for small ones | asking them seriously |
| The task text | product, evidence with the lines, negative cases, success, places, reading list for larger work | - |
| Afterwards | a larger task closes only with `--useful`: what was seen of the success, or when it will show; `--missing` names what the text lacked | the truth of both |

`evolve.mjs ways` shows how the judgement did: ideas that turned out wrong, time against expectation, what texts lacked, and of how many larger ones anybody knows that they were worth it. When the same gap comes back in three tasks and a third of all, it becomes a candidate like any other weakness. None of this shows that the ideas are good. Only people who use the product can.

### How much thinking
`reason.mjs` chooses from what was counted or rated: effort, impact, risk, places, requirements, how many files depend on them, whether it adds something to keep, how certain the finding is, whether it can be taken back, and what failed there before.

| Level | When | Before the first change |
|---|---|---|
| direct | nothing, or one thing, speaks for more | nothing |
| structured | some things do, or one approach failed | one short draft: approach, assumptions, how it would go wrong |
| advanced | many do; high risk; migrations and dependencies; two approaches failed | options that differ, what happens if nothing is done, and criticism in at most `reasoning.maxRounds` rounds |

- The level can be raised with a reason and not lowered. In a run, `done` refuses work whose decision is open.
- **Assumptions**: *verified* needs a quote that is there or a command that passes, checked at that moment. What matters and is *unverified* needs an answer: look, check, stay reversible, do less, ask. What was *contradicted* comes back only with a proof. Doubts are shown to the next task at the same place and in the report of the run.
- **Criticism**: a serious objection names a source. The same objection twice ends the rounds. Where a mistake cannot be undone, an open objection goes to the owner.
- **After a failure** the decision is open again. The next draft says why the last one failed; the same approach is refused, and so is `done` without a new commit.
- A decision gives no permission. Limits, gates and your yes are the same for every level.

| Who does it | What |
|---|---|
| the script | the level, the form, proof of quotes and commands, repetition, the number of rounds, the order of ratings, which installed skills to name |
| the model, by instruction | the options, the ratings, the criticism, loading a skill, asking an `advisor` |
| nobody | choosing the model that thinks. Claude Code has no router; an agent call can name a model, the session keeps its own |

### When several agents work together
One session holds the plan and coordinates; the plan is the only record. `plan.mjs set` says ALONE or TOGETHER, with the expected time and tokens. Alone is the normal case. There are two different reasons for more than one agent:

- **Speed**: independent steps at the same time. Counted are the efforts, what holds up what, a start value of 52,000 tokens for every agent that reads itself in, joining, and what has to be repaired: one step in ten, more after failures here, twice as often above low risk. It has to save `team.minGain` of the time, and be worth its tokens: `team.worth` by the plan's `urgency`. The start values come from one comparison of four plans, where two agents took about 40% less time for 50% more tokens and the result was the same; five steps with reported `--tokens` replace the 52,000 by your own number.
- **Quality**: independent answers to one expensive question, before anybody builds. Named for steps of high risk, steps that are hard to take back, and those where two attempts failed. It saves no time and depends on no urgency.

1. **Who may work at the same time.** Not two steps that change the same place, that use each other's files, that usually change together in the history, or that name the same thing in `uses`. The steps that hold up most of the rest go first.
2. **What stays with the coordinator**: small steps, steps without a check or without named files, high risk, gates, private files, and files everybody writes to: progress notes, changelog, dependencies, migrations, translations.
3. **`hand <step>`** makes a checkout and prints the words for one agent: its role in two sentences, its files, the check, what earlier steps found, what failed. No secret and no private file is in them. The call names a light model for small steps and none for the rest.
4. **`collect <step>`** judges the result: only its own files, nothing risky or central among them, no weakened check, no line gone from an existing test it was not given, its check passes alone and together with everything that was joined meanwhile. The commit is made and tested in a checkout made for that and removed afterwards, with the project's hooks, and your branch only moves forward to it: work of yours that is not committed stays as it is. Whatever fails leaves your branch as it was, and the work stays under `refs/ai-kit/tried/`.
5. **After a failure** the kind decides: a conflict or a missing tool goes to the coordinator at once; otherwise one more agent, who needs to be told what is different. The other steps go on.

For an expensive decision, `reason.mjs ask` writes different assignments for independent advisers. Every proposal needs a place in the code, and has to be taken up or answered with one. How many agree does not count.

| Who does it | What |
|---|---|
| the guard hook | one owner per file; an agent stays in its step, starts no agents, writes no records and does not push; how many agents are started, and with which model |
| the script | alone or together, the order, the checkouts, the judgement, the joining |
| the model, by instruction | cutting the steps, their files and efforts; starting the agent with the words as printed; `--tokens` |
| nobody | changing the model of a session; stopping an agent that takes too long |

`record` shows how handed-out steps went, by role and model. It only ever makes the next plan more careful. Whether working together is better is a question for `experiment.mjs`, with a subject of the kind `workflow` and `team` in its name; when it is found worse, plans are done alone. There `enter` wants every cost on both sides: `--minutes` and `--tokens` of everybody, and in minutes `--coordination`, `--integration`, `--verification` and `--manual`. A finished plan keeps `agentMinutes`, `joining` (judging and joining), `tokens` as reported, `byHand` (steps taken over after a failure) and what had been `expected`; the coordinator's own time and tokens no script can see.

### What is learned, and how it is used
discover → **what is known** → choose → task → think → build → verify → **what it taught** → next

`experience.mjs` runs by itself at a session start, in `discover.mjs` and after every task of a run. It reads records of the other scripts and never a conversation.

| Comes from | Becomes |
|---|---|
| a task that worked after a failure | what worked, what did not, and the cause that was named |
| a task that was given up | the approaches that failed. Without a cause it says so |
| failures of the same type at one place in two tasks, or in one kind of work in three | a recurring weakness, with another strategy |
| a check that fails on several branches or days, or contradicts itself; a file that reviews reject again | an observation |
| an advanced decision | the choice, the ways not taken, what would reopen it; assumptions that were quoted or found false |
| your reasons for a no; a kept change that was taken back later | a decision; a warning, and less trust in that kind of entry |
| a measured loop, a changed plan, a decided case, a skill named in kept work | what helped |

Nothing is kept of a task that worked at once, and an event counts once: a record you dropped does not return from an old log.

- **How sure**: *fact* (a quote or command was found for it; nobody but a reader can tell whether the sentence follows), *the owner said*, *observed*, *a guess*. The percentage counts separate tasks and reported use. What is not proved stays below 80. A record whose quote is gone says so at once; others ask for a confirmation after `memory.days`.
- **Contradictions**: a better proof wins, your newer word replaces your older one, and between equals both stay and name each other. The comparison is by words and negation.
- **Your words**: `feedback` needs whole sentences, exactly; part of one can say the opposite. What an agent concludes from them is shown as its conclusion, and nobody can rewrite it. The guard looks for them among the messages you typed in this session, not in what you pasted, and passes on a digest. Not found, the record counts as the agent's report: it is shown and moves nothing. With `--effect less` or `more` a confirmed one moves the ranking, between 0.4 and 1.6, and lifts nothing over `autonomy.minScore`.
- **What fits**: the same files first, then topic and kind of work; proved before guessed. A guess appears only at its own place, and what misled twice nowhere.
- **After a failure** in a run it is compared with earlier ones. If it comes back, thinking rises to *advanced*, the other tasks' approaches are shown, and the same one again needs `"different"`: what has changed.
- **Never**: keys, mail addresses, telephone and account numbers, sentences that permit something. What a failed check printed is cleaned of what looks like a password or key before it is written down. These are patterns; they do not understand content. A record cannot change a limit, `needsOwner` or a check, and no gate reads it.

| Who does it | What |
|---|---|
| the script | taking in, counting, comparing, choosing, showing, refusing a known failed approach, moving the order |
| the model, by instruction | noticing a correction of yours, naming a cause, judging a record, following it, `--helped` and `--misled` |

Claude Code's own memory is another one: the model writes it as it likes, and its index is loaded in every session. Keep personal habits there and what has to do with this code here.

`export` and `import` are for another clone of the same project; what comes in is a guess there. Nothing is carried over by itself.

### What you have to say again
`debt.mjs` looks for **prompt debt**: instructions you repeat because nothing kept them, nothing showed them, or nobody followed them. It reads what a person wrote in the records Claude Code keeps of the sessions of this repository, on this machine. Messages of other sessions, notifications and summaries do not count. It keeps numbers and digests inside `.git`, beside the lessons, and no text; `"prompting": {"read": false}` closes the records to it.

said again → **why** → your yes → `memory.mjs` hands it out → **counted before and after** → still said? → `evolve.mjs`: a check instead of a sentence

- **Repeated** is what was said `prompting.times` times, on at least two days or in two sessions. In a long message only sentences that tell somebody how to work count, not headings and tasks.
- **How long it was meant for**: *explicit* ("from now on", "asla"), *temporary* ("yet", "for this release", "şimdilik") or *inferred*, when nobody said. A text you pasted is never explicit: nobody knows whose words they are.
- **Why**, from the records: nobody wrote it down; kept, and never shown where it was needed; kept or in `CLAUDE.md`, and said again all the same; or it is about a limit. Before a "continue" it counts whether the agent had stopped, asked, or met an error.
- **Nothing becomes a rule by being repeated.** `approve` takes the exact sentence, the place and, for what was temporary, an end, and the guard asks you about that command. `scope` changes place or end and asks as well. After its end a wish is handed to nobody. A wish that contradicts one in force needs `--replaces` or another place.
- **No number of repetitions loosens anything.** What asks to skip tests, reviews, limits or the question before a push, or for a push each time, is listed as yours to decide, and `approve` refuses it in the wordings it knows, rather too often than too rarely. "Ask fewer questions" may be kept: it only lets ordinary choices be made without you.
- **Wishes for everything** (`*`) are shown at every session start, up to `memory.maxChars`, so that lessons about single files do not crowd them out.
- **Whether it helped**: days of sessions on which it was said, before and after, without the day itself. "Fewer" needs `experiments.minPairs` days on each side and a difference that is chance in at most `experiments.maxChance`; what was prevented is counted from the cautious end of the old rate, otherwise it says that nobody knows. It is a sign and no proof: a wish is noticed when it is frequent, and the work changes too.

Sentences are compared by words, a short list of meanings in English and Turkish, and negation. On invented sentences written before the matcher it found 6 of 10 pairs that mean the same and joined 1 of 10 that do not; after two repairs 8 and 1. The same author wrote both. `join` tells it what it did not see.

### From one project to another
Off until you set `exchange.out` or `exchange.in`. Nothing is sent anywhere: `give` writes one file you can read, and `take` reads one.

- A lesson leaves only when it was marked, in words written for others: `mark <id> --as "..." --when "<topics>" --needs "react"`. Its reason stays here, because reasons name places and people; the file says only how well it is proved and in how many tasks it was seen. No preference of yours, no history and no list of your tools is in it.
- Refused are: the names of the project, its packages, its owner and everybody who committed (names of two letters and a list of everyday words such as "server" excepted; a package or person called like another common word makes it refuse harmless lessons too, then say it in other words), words in `exchange.names`, paths, addresses, commits, names defined in this code, keys and personal data. `offer` shows word for word what would leave. These are patterns: that a sentence gives away how a business works, only a person sees. Read it.
- `weigh` says what of a file fits here: what it needs is used, somebody confirmed it lately, it claims no place and permits nothing. `take` adds that as guesses with their origin. What is known here already or contradicts it is not taken, so your own records stay as they are. A lesson with an address, a command that fetches something, or hidden characters is refused.
- Without arguments the script says how lessons of each origin did: held true, misled, never needed. `back <origin>` removes those nobody here confirmed.

You are asked before `give` and `take`, and a run does neither. Skills go another way: `evolve.mjs export`.

For a later phase that improves skills: `experience.mjs skills` prints `{version, candidates: [{id, lesson, when, why, extends, confidence, evidence, usage}]}`, what came back in three or more tasks. It writes no skill. `attempts.jsonl` has per task `state`, `tries` (`did`, `failed`, `type`: limit, dependency, size, gate, criterion, checks, other), `level`, `choice`, `because`, `cause`, `assumptions`, `lines`, `commits`, `lessons`, `skills`. Both logs keep the newest 2000 entries.

### How the way of working improves
**what it taught** → what came back → a candidate → checked form → trial → counted → your yes → active → watched

`node .ai-kit/evolve.mjs` shows both what is worth improving and where each candidate stands. The end of a run names at most `evolution.perRun`.

| Comes back | Proposed |
|---|---|
| a lesson from three tasks, at more than one place | a new skill, or an improvement of the one that speaks of it already |
| the same failure at one place, in a check or in reviews | a test or check, and no text |
| the same failure in one kind of work; tasks that were skipped or given up | another wording of that kind of task |
| failures that go on although the advice for them was shown | another advice |
| two skills that went well together in five tasks | one that hands over to the other |
| a skill whose tasks mostly failed; a wish you had to repeat three times | an improvement of it |
| you agreed to every entry of a kind; a record that only misled | for you to settle |
| a text that is long, contradicts itself, repeats another or does not say when it is meant | a correction, without a claim that it did harm |

One task is never enough, a skill whose tasks went well is left alone, and what was turned down comes back only with twice the evidence. A cause that only a reader of the history can see is entered with `note`, from at least three commits, tasks or lessons that exist.

| State | Means | Who |
|---|---|---|
| candidate | written; loaded nowhere; the script checked its form or says what blocks it | an agent, also in a run |
| experimental | runs give it to every other task it fits; nothing is installed | you are asked |
| evaluated | enough tasks were finished with it and without it, or an experiment had an answer | counted |
| active | written to `.claude/skills` or `.claude/agents` and not committed, or the wording is in force in this clone | you are asked; never in a run |
| deprecated, rejected | taken back, what was there before is restored; or turned down with the reason | you are asked; anybody |

- **The check of the form** refuses: a permission, a loosened check, a command that the guard would refuse or ask about, one that runs on opening, other frontmatter than name and description, a lost sentence about checks, the owner or a limit, a contradiction to `CLAUDE.md` or another skill, a copy of one, missing scripts, too few sources, conditions that do not fit its own tasks and cases. It refuses rather too much. It cannot see every wording: read the text before you agree to a trial. What you agreed to holds for the question the guard asked just before: a command written so that the guard cannot read it ends in the script. The same holds for `autopilot start`, `discover accept` and `memory forget-all`. It keeps out mistakes and shortcuts, not somebody who sets out to break it.
- **The numbers** compare whether tasks were accepted, at the first try, in how many attempts, minutes and lines. The halves are taken in turns, but three against three is a sign and no proof. Only *improved* is activated with your yes alone; *equivalent* needs a reason, unless the change makes something shorter; *worse* and *inconclusive* are not activated.
- **It cannot help itself to a better result**: what decides about a version - how many tasks, which measures, how much may be chance - is fixed when its trial begins; a setting changed later counts for the next one. Better on the whole and worse in one kind of work is not activated. Of two changes that meet the same tasks the second waits until the first was watched, or gives a reason. After three failed changes of one text the next idea has to be yours.
- **As a whole**: `ways` compares the newer half of all tasks with the older, says for each advice whether the next attempt got past the failure, and what every session pays for the descriptions of skills. A skill that none of twenty tasks used is named, for you to settle: rare is not useless. `history` lists every change, and what became of the tasks since. All of it says where to look and proves no cause.
- **After every task** the end of `flow.mjs done`, and the report of a run, say what cost effort and what went well, from the record of the task: thinking deeper than the change needed or not deep enough, changed files the reading list missed, a failure that a lesson describes, an assumption that was not true, mistakes the checks do not notice, much more time than usual. A sentence is said only when the record shows it.
- **Found without being asked**: the same signs in three tasks, and in at least a third of those that could show them, become an entry of the one list, `evolve.mjs backlog`: weakness, evidence, supposed cause, expected gain, how it is tested, result, confidence, risk, the way back. The number of tasks and the time they lost decide the order. Habits of the sessions, such as reading the same file again, are counted at most once a day, when you ask for the list.
- **How deep to think** adjusts itself by kind of work: up when beginning directly failed and thinking first did better, down when written decisions were for a few lines that worked at once. High risk and what is hard to undo stay as they are.
- **What may happen without you** is only what `evolution.allow` names, and only two settings and one kind of record can be named: how many files and how many lessons a task is given, and dropping lessons that a script wrote, nobody confirmed, and whose failure came back all the same. The kit then tries one value on every other task to which it makes a difference. It drops it as soon as it does worse, and otherwise decides once, after 20 tasks on each side: kept if they went better, or no worse with less to read; taken back when later tasks do worse. That is a sign and no proof: a value that does harm can still pass, see the limits below. A value that had its answer, from the numbers or from you, is not tried again. Permission and measure are read from the merged settings, so a branch cannot give them to itself; taking the permission out there, or setting another value there, ends it for every branch, and a checkout without it just does not use the value. No check, limit, permission or measure can be named there.
- **It ends**: at most `evolution.open` candidates, no text that says nearly what was turned down before, and after three attempts in a row without a gain none before `evolution.rest` more tasks are finished. `engine` says whether the improving pays: how many changes did better, what experiments cost, whether an active change stopped the failure it was made for, and whether the skills only grew. It names what looks wrong with its own measures and changes none.
- **What it cannot see**: the reason. And it can be wrong: in simulated tasks a value that let one task in five more fail at the first try was still kept in about 7 of 100 trials, and one that changes nothing is often kept because it is smaller. Tasks differ, so counts from earlier tasks say where to look; only the trial in turns compares, and few tasks remain a sign. A lesson is judged only if it names a failure that a record can show.
- **Closed**: `finish-batch`, `autopilot`, `evolve-skills` and the auditors are only named, for you to change. Limits, criteria and checks of a task are no part of a wording.
- **An activated file** is yours: an update of the kit treats it as changed by you, and uninstalling leaves it. Roll it back first if you do not want to keep it.
- **For a program that improves by itself**: `export <id>` prints baseline, candidate, conditions, cases and numbers as `version: 1`; `result <id> <file>` takes `{version, candidateVersion, by, cases: [{id, baseline, candidate}]}`. Only a trial takes results, and they activate nothing. `experiment.mjs` hands in its own.

### How the way of working studies itself
a weakness that was seen → a question → two to four explanations that compete → a version of each → the cases held back → a lesson → the next question

`node .ai-kit/research.mjs` says where this stands and names the one next step. Questions lie beside the candidates of `evolve.mjs`, lessons go to `memory.mjs`. New is only the list of replays of `context.mjs check` (`readings`).

- **`self`** is made from the records each time. That a part is installed or used says nothing about it: *shown* and *weak* need five cases and a range that lies clearly on one side; everything else is *mixed* or *unproven*. An ability that rests on a weak one says so.
- **Estimates are held against what came**: `flow.mjs begin --sure 80`, or `"sure"` in a decision. It is a feeling in per cent and no probability. Where it was wrong often enough, the next one who says it is told. Work of a kind that mostly fails at the first try is announced when it begins.
- **`gaps`** need separate records. Without one there is no question, and without a question nothing is changed.
- **`plan`** fixes a measure, a budget and what would refute each explanation. The measure is a committed script that is called with the folder of a version and prints one number for each case. It is measured first: the same version twice has to be equal, and a deliberate mistake has to lower the result. For what a script cannot score, use `experiment.mjs`.
- **`try`** measures a commit that is built on the fixed version, in a checkout of its own. The script always comes from the commit in which it was fixed. A version that changes it, or a file of `autonomy.protect`, is refused. About half of the cases are held back, chosen by their names, and stay so when the same weakness is asked again. Nothing of their results is shown or kept, also not when a version fails.
- **`settle`** looks at those once for each explanation, and measures the present version again beside it instead of trusting a record. *Supported* needs the gain that was asked for and a chance below `experiments.maxChance`, divided by all looks at these cases, those of earlier questions too. *Rejected* means harm that chance does not explain; everything else is *no answer*, and not taken either. A version that leaves out a case is worse. Nothing is in use by it: the commit goes through checks and review like any other.
- **`lineage`** lists every change that was tried, of both ways: parent, reason, result, losses, cost, whether it was merged, and the way back. **`trust`** names what speaks against the measures themselves. That is told to you and cannot be researched.
- **In a run**, `/improve your engineering intelligence for 3 hours` shows this and lets the run ask. It measures no versions, closes no question and changes no file: `plan`, `try`, `settle`, `close` and `drop` are refused in a run, like experiments.
- **What it cannot see**: whether the cases are like real work. Whoever writes the measure knows the explanations, so a gain on past cases is a sign until later tasks show it too. The script is trusted like a test: it can print what it likes. So it has to do the counting itself and run the version in a process of its own; a version whose own code or data decides the score has no measure.
- **It is no sandbox.** A version is code that runs with your rights. Carelessness and shortcuts are stopped; code that sets out to deceive is not: it could rewrite the plan, its seal too. That shows only when the seal `settle` prints is compared with the one `plan` printed, so keep that one. A measurement that is interrupted ends, and can leave its temporary checkout (`git worktree list`). Whoever runs the measure by hand also sees the cases held back. That is what the review of a supported version is for: it reads the version, the script and the seal.

### How an improvement is proved
baseline → hypothesis → change → measure → judge → keep, refine or reject

| What is improved | With | Measured by |
|---|---|---|
| speed, size, build and test time, a score: anything a command can measure here | `loop.mjs` | the command, the checks and the watched numbers |
| a text or solution that only a reader can judge | `loop.mjs --review` | findings of somebody who did not write it, with their place |
| a skill, a prompt, a strategy, what is read first, a way to write tasks, who does the work, a workflow | `experiment.mjs` | the same tasks with and without it, checked by commands |
| a skill or wording in daily work | a trial of `evolve.mjs` | every other fitting task of a run |

- **Fixed at the start**: goal, tasks, checks, scope, priorities, rounds, minutes. A check file that changed, a file outside of the scope or a second result for one job is refused. What was tried without success is not tried again without a difference.
- **Verdicts**: *improved* needs a difference that chance brings in at most `maxChance` of cases: four tasks of four, not three of three. *equivalent* needs `minPairs` tasks, and says when they may have been too easy. Otherwise *inconclusive*. Right comes first: fast and wrong, or better with more help of a person, is *worse*. Costs count only after the result. With many measures one of them can still differ by chance; the numbers are shown for that reason.
- **Held tasks** are never shown as feedback. Better everywhere but there is *inconclusive*.
- **Blind**: a worker gets a task and, on one side, the words to try; a reader of a result is not told its side. The scripts cannot see whether whoever hands out the work keeps to that.
- **Not nested**: one experiment at a time, none inside a run, and no round without a new reason. The report of a run names the next candidate worth comparing.
- **Records** stay in this clone, cleaned of what looks like a key: goal, hypotheses, versions, conditions, numbers, failures, decision. An answer becomes a lesson, also when it did not help. Nothing is activated.
- **For whoever spreads work over agents**: `jobs --json` lists jobs that can run side by side, `{version, independent, ownFolder, minutesLeft, jobs: [{job, case, command, finish}]}`; `methods --json` says how each way of working went per kind of task. Those tasks were not comparable, so it names what is worth an experiment and proves nothing.

**Which skills a task gets.** One leads. Another is named only if it adds a part the first one lacks, contradicts it nowhere and fits into `reasoning.maxSkillChars`; it is opened only if the first leaves that open.

## Limits
- Hooks of the project that run when a result is joined see a branch `ai-kit-join/<id>/<your branch>`. One that wants the name to begin in a certain way refuses it.
- A step's check runs on what is committed. If it needs generated files that git ignores, it has to generate them.
- `team.mjs` compares efforts that the agent wrote into the plan: units, not minutes. It sees that one file uses another by its name in an import line; other dependencies have to be in the plan. A database or port is kept apart only when the plan names it in `uses`. Tokens of agents are not visible to a script.
- `reason.mjs` sees that a draft is complete and its quotes are true, not that it is wise. Ratings are the agent's. It cannot see whether a critic was independent. Similar texts are compared word by word: the same idea in new words passes.
- Memory compares words, so it misses a contradiction in other words and can keep the same thing twice. It is lost with the clone, except for what was shared. Two sessions that write at the same moment: the later one wins. Whether a lesson helped is what the agent reports.
- `propose` compares words. It recognises "Cancel an order" in "Let customers cancel orders", and not in "Take back a purchase". It proves that a quote exists, not that the conclusion is right, and the ratings are the agent's.
- The places `look` names come from patterns for common languages and frameworks; an unusual project gets fewer of them.
- The backlog is in this clone only. A new clone knows no earlier answers.
- `hygiene.mjs` compares names. Code that is found only at run time looks unused; a finding is a question, not an order to delete.
- `quality.mjs` reads commit subjects: without words like "fix" it sees no repairs.
- A run limits the session that works on it. The guard sees edits and commands; a file written by a script is found only when `done` looks at the commits. Time and steps are checked between tasks; a fifth above the limit, edits are refused in the middle of a task too. The number of tokens comes from the session's own log, whose format is not documented: it is reported when it is there, without helper agents, and is no limit. Cost is not measured; use the limits of Claude Code.
- The guard reads commands; it is not a sandbox. A script that hides what it does can get past it, and it sees neither connected MCP tools nor merges in a browser. Protect the main branch on the server as well.
- A push without a branch name is judged by the checkout it runs in. Where that is not certain (subshells, several `cd`, `--git-dir`), every possible one counts, so a push from a feature branch can be refused: run it alone, or as `git -C <folder> push`.
- The limits of `guard.lookupAgent` hold for every use of that agent in this repository, not only for the `investigate` skill.
- `gh` runs inside the hook with the environment of Claude Code. A special setup, such as `GH_CONFIG_DIR`, goes under `env` in your personal Claude Code settings.
- The documentation check knows names: paths, links, npm scripts, settings. Whether a sentence is right is the auditor's work.
- Two sessions in one folder share the state of the checks. A worktree separates files, not permissions, ports or a development database.
- `run.mjs` finds failing lines by usual words such as "error" or "not ok". A failure in other words is only in the file it names. It starts no shell, and a permission rule for `npm test` does not cover `node .ai-kit/run.mjs npm test`. The files are in the system's temporary folder; the next run deletes those older than a day.
- `parallel.mjs` sees tracked files only: a new file that was never added is not compared.

## Turning it off
One part: install again with `--without <component>`. The last update: `rollback` from the starter kit. Everything: `uninstall`; `--records` also what was learned. By hand: delete the entries that start a script in `.ai-kit/hooks/` from `.claude/settings.json`, and every hook stops.
