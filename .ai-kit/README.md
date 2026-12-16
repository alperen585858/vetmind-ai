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
| Worktrees | hooks judge the checkout named in their input; a verdict counts while some checkout holds exactly the reviewed content; `node .ai-kit/parallel.mjs [paths]` shows shared files and merge conflicts |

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
| `reasoning.maxRounds`, `reasoning.maxAdvisers` | rounds of criticism for one decision; `advisor` agents it may suggest, 0 for none | 2, 2 |
| `reasoning.maxSkills`, `reasoning.maxSkillChars` | skills named for one task, and the room they may take together | 3, 7000 |
| `evolution.minTasks`, `evolution.perRun` | separate tasks before a change of the way of working is proposed; proposals at the end of a run | 3, 2 |
| `evolution.minTrials` | tasks finished with a version on trial, and as many without it, before it counts as evaluated | 3 |
| `evolution.maxChars`, `evolution.max` | size of a generated skill; candidates kept | 3000, 60 |
| `experiments.priorities` | weight from 0 to 10 of single measures, such as `{"minutes": 4}`; 0 leaves one out. `correct`, `accepted` and `asked` can never be paid with | see `compare.mjs` |
| `experiments.maxChance`, `experiments.minPairs` | how often a difference may be chance before it counts; tasks on both sides before "equivalent" is said | 0.1, 5 |
| `experiments.maxRuns`, `experiments.maxRounds`, `experiments.maxMinutes` | jobs, rounds and minutes of one experiment | 24, 3, 120 |

## Learning and planning
Each script explains its commands in its first lines.

| Script | Use |
|---|---|
| `discover.mjs` | `look`: what the project is and from which sides to look at it; `propose`: checks ideas and adds them; ranked list; `prompt <id>` and `next` write the task; `accept`, `done`, `dismiss`; `backlog`. `perspectives.mjs` and `backlog.mjs` are its parts |
| `hygiene.mjs`, `quality.mjs`, `learn.mjs` | dead and doubled code; hotspots and how the checks do; failures that repeat |
| `memory.mjs` | what was learned: `find`, `show`, `list`, `add`, `feedback`, `confirm`, `correct`, `retire`, `drop`, `share`, `export`, `import`, `check`, `forget-all` |
| `experience.mjs` | takes records out of the history and shows failures that come back; `skills`: what could become a skill, as data; `effect`: what became of tasks that were given lessons |
| `evolve.mjs` | turns what came back into a candidate for a better skill, instruction or wording: (none), `review`, `note`, `form`, `draft`, `refine`, `check`, `trial`, `activate`, `rollback`, `reject`, `show`, `export`, `result` |
| `experiment.mjs` | the same tasks with and without a change: `form`, `plan`, `jobs`, `task`, `enter`, `review`, `show`, `refine`, `decide`; `methods`: which way went well for which kind of task |
| `compare.mjs` | weighs several measures into improved, equivalent, worse or inconclusive. No command of its own |
| `skills.mjs` | which installed skills serve one task, and where two of them say the opposite or the same. No command of its own |
| `case.mjs`, `loop.mjs`, `plan.mjs` | hard question, measured improvement, checked plan |
| `reason.mjs` | how much thinking a task deserves; options, assumptions, criticism and the decision: `open`, `decide`, `critique`, `settle`, `show`, `list` |
| `autopilot.mjs`, `limits.mjs` | the development cycle within `autonomy`; `status`, and `halt` from any terminal |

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

### A development batch
`/autopilot 3 tasks, only accessibility` starts one. You confirm the start once; the question shows the limits. Then, until a limit is reached or nothing is worth it:

choose → assess → decide the approach, where it is worth it → build → `done` judges → keep, rethink or take back → record → next, or look for new opportunities

| Mode | Does |
|---|---|
| `discovery` | looks, ranks and writes tasks; every edit in the project is refused |
| `assisted` | builds only entries you accepted before the start |
| `autonomous` | builds what is inside scope, kinds, risk and size |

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
| after the session was closed | nothing starts by itself. Open a session and type `/autopilot`; state and time limit are still there. The clock runs on meanwhile |

State is in `.git/ai-kit-learning`: `autopilot.json` (the run), `autopilot-last.json` (the last report), `attempts.jsonl` (what was tried and how it ended), `reasoning.json` (the last 60 decisions), `reasoned.jsonl` (how they came about, in numbers).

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

`export --general` prints only records marked `--general`, without paths. `import` takes them in as guesses: what is true elsewhere has to prove itself here. Nothing is carried over by itself.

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
- **Closed**: `finish-batch`, `autopilot`, `evolve-skills` and the auditors are only named, for you to change. Limits, criteria and checks of a task are no part of a wording.
- **An activated file** is yours: an update of the kit treats it as changed by you, and uninstalling leaves it. Roll it back first if you do not want to keep it.
- **For a program that improves by itself**: `export <id>` prints baseline, candidate, conditions, cases and numbers as `version: 1`; `result <id> <file>` takes `{version, candidateVersion, by, cases: [{id, baseline, candidate}]}`. Only a trial takes results, and they activate nothing. `experiment.mjs` hands in its own.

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
One part: install again with `--without <component>`. Everything: `uninstall` from the starter kit. By hand: delete the entries that start a script in `.ai-kit/hooks/` from `.claude/settings.json`, and every hook stops.
