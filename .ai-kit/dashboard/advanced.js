// The detailed pages, for those who want them. They show the same records as the simple ones, with everything in them.
import { act, picture } from '/data.js'
import { guesses, h, rail, span, split, weekly } from '/charts.js'
import { STATES, clock, command, day, empty, facts, filtered, fold, go, head, mark, number, pairs, part, plural, said, share, state, table } from '/ui.js'


const taskFold = (t) => fold(t.id, t.title, [t.kind, t.minutes !== null ? span(t.minutes) : null, t.state === 'open' ? mark('busy', 'in work') : state(t.state)].filter(Boolean).map((x) => (typeof x === 'string' ? h('span', {}, x) : x)), pairs([
  ['Reference', h('span', { class: 'id' }, t.id)], ['When', clock(t.at)], ['Done by', t.by === 'run' ? 'an autonomous session' : 'an ordinary session'], ['Risk', t.level], ['Took', t.minutes === null ? null : `${span(t.minutes)}${t.expected ? `; expected about ${span(t.expected)}` : ''}`], ['Lines changed', t.lines],
  ['Why it ended', t.why], ['Waits for', t.needs], ['Attempts', t.tries.map((x) => `${x.did ?? 'an approach'}${x.failed ? `. Failed: ${x.failed}` : ''}`)], ['Criteria', t.criteria?.map((c) => `${c.text}: ${c.result ?? 'not checked yet'}`)],
  ['Skills', t.skills?.join(', ')], ['Worth seen afterwards', t.useful ? `${t.useful.seen ? 'yes' : 'no'}${t.useful.text ? `, ${t.useful.text}` : ''}` : null], ['Missing in its text', t.missing && [t.missing].flat().map((m) => (typeof m === 'string' ? m : m.what ?? JSON.stringify(m)))], ['Files', t.files], ['Commits', t.commits.join(', ')],
]))
const RUNS = { discovery: 'Look only', assisted: 'Build what you accepted', autonomous: 'Choose and build' }
const mean = { discovery: 'Finds and writes tasks, changes nothing', assisted: 'Builds only ideas you said yes to', autonomous: 'Chooses its tasks within the limits' }

function overview(d) {
  const { project: p, run, checks: k } = d
  const bad = d.health.filter((x) => x.bad)
  const title = run ? run.goal ?? 'A session is open' : bad.length ? `${plural(bad.length, 'thing')} to repair` : d.standing.length ? 'Work is open here' : 'Nothing is running'
  const verified = k.result === null ? mark('warn', 'not checked') : k.result === 'nothing to check' ? mark('none', 'nothing to check') : state(k.result)
  return [
    head(title, run ? [state(run.state), ` on ${run.branch}. ${span(run.time.active)} worked, ${span(run.time.left)} left.`] : d.last ? `The last session ended ${clock(d.last.ended)}: ${d.last.stop ?? 'finished'}.` : 'No autonomous session has run in this project yet.'),
    run && part('This session', null, rail(run), h('p', {}, go('settings/session', 'Follow or control it'))),
    part('Where the project stands', null, facts([
      ['Branch', p.branch, `${plural(p.ahead, 'commit')} ahead of ${p.base}`], ['Not committed', plural(p.changed, 'file')], ['Checks for this content', verified, k.risk === 'none' ? 'no code changed' : `${k.risk} risk${k.reasons.length ? `: ${k.reasons.slice(0, 2).join(', ')}` : ''}`],
      ['Independent review', k.audit === 'not needed' ? mark('none', 'not needed') : k.audit === 'needed' ? mark('warn', 'needed') : state(k.audit)],
    ])),
    d.standing.length > 0 && part('Open here', 'What a new session would go on with.', h('ul', { class: 'plain' }, d.standing.map((s) => h('li', {}, s.text, s.next.split(', then ').map((x) => command(x.startsWith('node ') ? x : `${s.next.split(/ (?=\w+, then )/)[0]} ${x}`)))))),
    d.health.length > 0 && part('Installation', null, h('ul', { class: 'plain' }, d.health.map((x) => h('li', {}, mark(x.bad ? 'bad' : 'warn', x.what), x.fix && h('div', { class: 'note' }, x.fix))))),
    part('Latest tasks', d.counts.tasks ? `${d.counts.done} of ${d.counts.tasks} recorded tasks were kept${d.counts.waiting ? `; ${d.counts.waiting} wait for you` : ''}.` : null, d.recent.length ? [d.recent.map(taskFold), h('p', { class: 'note' }, go('settings/tasks', 'All tasks'))] : empty('No task was recorded yet. Every task that Claude Code begins with the kit appears here.')),
    part('Installed', null, h('p', {}, p.version ? `Version ${p.version} with ${p.components.join(', ')}.` : 'This folder has the scripts of the kit, and no record of an installation.', ' ', go('settings/capabilities', 'What it can do')), h('p', { class: 'note' }, h('code', {}, p.path))),
  ]
}

function session(d) {
  const { run, last } = d
  const lastPart = last && part('The last session', `${last.goal ?? 'No goal was named'}. ${clock(last.started)} to ${clock(last.ended)}. Ended because: ${last.stop ?? 'finished'}.`, last.tasks.map(taskFold), last.report.length > 0 && fold('report', 'Its report', [], h('ul', { class: 'said' }, last.report.filter((l) => l.trim()).map((l) => h('li', {}, l.replace(/^[\s-]+/, ''))))))
  if (!run) return [head('Autonomous session', 'Say what should get better and for how long. The rest is chosen, built, checked and kept or taken back by itself.'), h('p', {}, go('home', 'Start one on the home page')), part('What it may do', 'Set by you in .ai-kit/config.json.', h('p', {}, `${s1(d.start.words)}.`)), lastPart]
  const b = run.budget
  const waits = run.tasks.filter((t) => t.needs)
  return [
    head(run.goal ?? 'A session without a named goal', null),
    h('p', { class: 'lead' }, state(run.state), ` since ${clock(run.started)} on ${run.branch}. ${mean[run.mode]}.`),
    part('Time', run.time.last !== null ? `The last sign of work was ${run.time.last < 1 ? 'less than a minute' : span(run.time.last)} ago.` : null, rail(run),
      h('div', { class: 'actions' }, run.state !== 'paused' && run.state !== 'stopped' && act('pause', 'Pause'), run.state !== 'stopped' && act('halt', 'Stop')),
      ['paused', 'stopped', 'too old'].includes(run.state) && [h('p', { class: 'note' }, run.state === 'paused' ? 'It goes on when you say so, in Claude Code:' : 'It can only be closed now, in Claude Code. The report says what was reached:'), command(run.state === 'paused' ? '/improve resume' : '/improve report')]),
    part('What it used', 'Of what this session may use. A limit that is reached ends it.', facts([['Tasks kept', ...budget(b.tasks)], ['Lines changed', ...budget(b.lines)], ['Commands and edits', ...budget(b.steps)]])),
    waits.length > 0 && part('Waits for you', null, h('ul', { class: 'plain' }, waits.map((t) => h('li', {}, h('h3', {}, t.title), h('p', {}, t.needs))))),
    part('Tasks', run.open ? null : 'None is in work at this moment.', run.tasks.length ? run.tasks.slice().reverse().map(taskFold) : h('p', { class: 'note' }, 'It is still looking for what is worth doing.')),
    part('What it may do', null, h('p', {}, `${s1(run.allowed)}.`)), lastPart,
  ]
}
const s1 = (t) => { const x = String(Array.isArray(t) ? t.join(', ') : t).replace(/\.$/, ''); return x[0]?.toUpperCase() + x.slice(1) }
const budget = ([n, max]) => [`${number(n)} of ${number(max)}`, h('span', { class: 'meter', 'aria-hidden': 'true', at: { display: 'block' } }, h('i', { at: { width: `${Math.min(100, 100 * n / Math.max(1, max))}%` } }))]

function tasks(d) {
  return [head('Tasks', d.total ? `${plural(d.total, 'task')} recorded in this project, from autonomous and ordinary sessions.` : null),
    d.work && part('In work now', null, h('p', {}, h('strong', {}, d.work.title), ` since ${clock(d.work.started)}`)),
    d.plan && part('The plan of this branch', d.plan.goal, h('ol', { class: 'steps' }, d.plan.steps.map((s) => h('li', { class: s.done ? 'done' : s.out ? 'here' : null }, h('h3', {}, s.do), h('div', { class: 'note' }, s.done ? 'done' : s.out ? 'with an agent' : s.after.length ? `after step ${s.after.join(', ')}` : 'open', s.check ? [', shown by ', h('code', {}, String(s.check))] : null))))),
    d.pictures.length > 0 && part('Before and after', 'Pictures that tasks took of the running product.', d.pictures.slice(-4).map((v) => h('div', { class: 'pictures' }, [['before', v.before], ['after', v.after]].map(([w, name]) => h('figure', {}, picture(name, `${v.view}, ${v.width} pixels, ${w}`), h('figcaption', {}, `${v.view}, ${w}`)))))),
    part('All of them', d.list.length < d.total ? `The latest ${d.list.length}.` : null, d.list.length ? filtered('tasks', d.list, { by: (t) => STATES[t.state]?.[1] ?? t.state, pick: 'All results', find: (t) => `${t.title} ${t.id} ${t.kind} ${t.files.join(' ')}`, draw: taskFold }) : empty('Nothing was recorded yet. In Claude Code just say what you want done; the kit begins the task and records its end.'))]
}

function agents(d) {
  return [head('Agents', `At most ${d.limits.agents} at once, ${plural(d.limits.calls, 'call')} per plan and ${d.limits.minutes} minutes each. Most tasks are done without any.`),
    part('At work', null, d.out.length ? h('ul', { class: 'plain' }, d.out.map((s) => h('li', {}, h('h3', {}, s.do), h('div', { class: 'note' }, `${s.role}, ${s.model}, since ${clock(s.at)}${s.files.length ? `; may change ${s.files.join(', ')}` : ''}`)))) : h('p', { class: 'note' }, 'No agent holds a step of a plan here.')),
    part('How they did', 'Each did other steps, so the rows are no comparison.', d.record.length ? table(['Role and model', '#Pieces', '#Accepted', '#First try', '#Minutes', '#Tokens', 'Failures'], d.record.map((r) => [r.who, r.attempts, r.accepted, r.first, r.minutes, r.tokens === null ? 'not reported' : number(r.tokens), r.failures.join(', ') || 'none'])) : empty('No agent has done a piece of a plan yet.')),
    d.pieces.length > 0 && part('The latest pieces', null, table(['Step', 'Role', 'Result', '#Minutes', 'When'], d.pieces.map((p) => [`${p.plan ?? ''} ${p.step ?? ''}`.trim(), p.role, state(p.result), p.minutes, clock(p.at)]))),
    part('Independent reviews', null, d.reviews.length ? d.reviews.map((r, i) => fold(`review-${r.at ?? i}`, clock(r.at), [state(r.verdict)], r.findings.length ? said(r.findings) : h('p', { class: 'note' }, 'No finding was recorded.'))) : empty('No review was recorded yet. Changes of medium and high risk need one before a merge.')),
    d.installed.length > 0 && part('Installed roles', null, h('ul', { class: 'plain' }, d.installed.map((a) => h('li', {}, h('h3', {}, a.name), h('div', { class: 'note' }, a.description)))))]
}
function project(d) {
  const o = d.objective
  return [head('Project', o ? o.text : 'No objective over several weeks is set.'),
    o ? part('Milestones', o.started ? `Since ${day(o.started)}.` : null, h('ol', { class: 'steps' }, o.milestones.map((m) => h('li', { class: m.reached ? 'done' : m.current ? 'here' : null }, h('h3', {}, m.title ?? m.id), h('div', { class: 'note' }, m.reached ? 'reached' : m.current ? 'in work' : `after ${m.after.join(', ')}`), m.tasks.length > 0 && said(m.tasks.map((t) => [t.what ?? t.id, t.state && t.state !== 'open' ? ` (${t.state})` : ''].join('')))))))
      : part('Objective', null, empty('An objective has milestones, a budget and conditions to stop. In Claude Code:', '/plan-work <what should be true in a few weeks>')),
    part('Branches', null, table(['Branch', 'Last commit', 'When'], d.branches.map((b) => [h('code', {}, b.name), b.subject, clock(b.at)]))),
    d.checkouts.length > 1 && part('Checkouts', null, table(['Folder', 'Branch'], d.checkouts.map((c) => [h('code', {}, c.path), `${c.branch ?? 'no branch'}${c.here ? ', this one' : ''}`]))),
    part('Latest commits', null, table(['What', 'Commit', 'When'], d.commits.map((c) => [c.subject, h('code', {}, c.id), clock(c.at)])))]
}
function improvement(d) {
  const allowed = Object.entries(d.limits.allow ?? {})
  const items = (list) => list.map((x) => fold(x.id, x.name ?? x.what, [h('span', {}, x.kind), state(x.state)], [pairs([
    ['Reference', h('span', { class: 'id' }, x.id)], ['Weakness', x.what], ['Seen in', x.tasks ? plural(x.tasks, 'separate task') : null], ['Expected', x.why], ['Change', x.change], ['Changes', x.target], ['Versions', x.versions], ['Tried in', x.trials ? plural(x.trials, 'task') : null],
    ['Result', x.result ? x.result.text : 'not measured'], ['Has to show', x.yardstick ? `after at least ${x.yardstick.minTrials} trials, chance at most ${x.yardstick.maxChance}` : null], ['Evidence', x.evidence], ['History', x.history.map((s) => `${day(s.at)}: ${STATES[s.to]?.[1] ?? s.to}${s.why ? `, ${s.why}` : ''}`)]]),
    x.rollback && [h('p', { class: 'note' }, 'Can be taken back at any time:'), command(x.rollback)]]))
  const live = d.items.filter((x) => ['candidate', 'experimental', 'evaluated', 'active'].includes(x.state))
  const past = d.items.filter((x) => !live.includes(x))
  return [head('Self-improvement', 'Weaknesses the kit found in its own way of working, what it tried against them, and what the records say about the result.'),
    part('The engine', allowed.length ? null : 'evolution.allow is empty: it finds and proposes, and tries nothing by itself.', d.engine.length ? said([d.engine].flat()) : null, allowed.length > 0 && pairs(allowed.map(([k, v]) => [k, `may try ${JSON.stringify(v)}`]))),
    part('Candidates, trials and changes in use', null, live.length ? items(live) : empty('No change is waiting, on trial or in use.')),
    part('Weaknesses', 'Things that came back in separate tasks. One time is no pattern.', d.weaknesses.length ? d.weaknesses.map((w) => fold(w.id, w.what, [h('span', {}, w.kind)], pairs([['Concerns', w.target], ['Why this kind of change', w.why], ['Seen in', w.tasks ? plural(w.tasks, 'separate task') : null], ['Evidence', w.evidence]]))) : empty('Nothing came back often enough to count as one.')),
    past.length > 0 && part('Ended', 'Rejected, retired and taken back. They stay on record so that nobody tries them again unknowingly.', items(past)),
    d.judgement?.length > 0 && part('Were the ideas right?', null, said([d.judgement].flat())),
    d.advice.length > 0 && part('Settings the records speak for', 'Yours to change.', table(['Setting', 'Now', 'Advice', 'Because'], d.advice.map((a) => [h('code', {}, a.setting), String(a.now), String(a.to), a.why])))]
}
function skills(d) {
  return [head('Skills', d.said ? `${d.said} of ${d.tasks} recorded tasks name the skills they used.` : 'No recorded task names a skill yet, so their use is not measured.'),
    d.list.length ? filtered('skills', d.list, { by: (s) => (s.kit ? 'of the kit' : 'of this project'), pick: 'All skills', find: (s) => `${s.name} ${s.description}`, draw: (s) => fold(s.name, h('strong', {}, `/${s.name}`), [h('span', {}, s.used ? `${plural(s.used, 'task')}, ${s.done} kept` : 'no use recorded'), s.manual && h('span', {}, 'only when you type it')], [h('p', {}, s.description), pairs([['Comes from', s.kit ? 'the kit' : 'this project'], ['Length', `${number(s.size)} characters`], ['First try', s.used ? share(s.first, s.used) : null], ['History', s.history.map((x) => `${day(x.at)}: ${STATES[x.to]?.[1] ?? x.to} (${x.by})${x.why ? `, ${x.why}` : ''}`)]])]) }) : empty('No skill is installed in this folder.')]
}
function memory(d) {
  return [head('Memory', d.list.length ? `${plural(d.list.length, 'lesson')}. A task gets at most ${d.limit} that fit it.` : 'What was learned here and applies again.'),
    part('Lessons and preferences', null, d.list.length ? filtered('memory', d.list, { by: (l) => l.kind, pick: 'All kinds', find: (l) => `${l.lesson} ${l.why} ${l.when.join(' ')}`, draw: (l) => fold(l.id, l.lesson, [h('span', {}, l.kind), l.outdated && mark('warn', 'outdated')], [pairs([['Reference', h('span', { class: 'id' }, l.id)], ['Because', l.why], ['Applies to', l.when.join(', ')], ['Think again if', l.reconsider], ['No longer true', l.outdated], ['Added', `${day(l.added)}${l.auto ? ', by itself' : ''}`], ['Confidence', `${l.status ?? 'kept'}, ${Math.round(l.confidence * 100)} of 100 by its proof and use`], ['Use', `given ${l.usage.given ?? 0}, helped ${l.usage.helped ?? 0}, misled ${l.usage.misled ?? 0}`]])]) }) : empty('Nothing is kept yet. Say in Claude Code what should be remembered, for example:', '/remember Keep explanations short')),
    d.answers.length > 0 && part('Answers about the code', 'Good as long as the lines they rest on stay the same.', d.answers.map((a) => fold(a.id, a.question, [a.state === 'holds' ? mark('good', 'holds') : mark('warn', a.state)], [h('p', {}, a.answer), h('p', { class: 'note' }, a.sources.join(', '))]))),
    d.decisions.length > 0 && part('Decisions', null, d.decisions.map((x) => fold(x.key, x.question, [h('span', {}, x.level), x.settled ? mark('good', 'decided') : mark('none', 'open')], pairs([['Choice', x.choice], ['Because', x.because], ['Failed since', x.failures || null], ['When', day(x.at)]])))),
    d.changes.length > 0 && part('Changes', null, table(['Lesson', 'What happened', 'When'], d.changes.map((c) => [c.lesson ?? c.id, [c.did, c.status].filter(Boolean).join(', ') || '–', clock(c.at)])))]
}
function debt(d) {
  if (!d.read) return [head('Prompt debt', 'prompting.read is off, so no session record is read.')]
  const rate = (t) => (t.messages ? `${t.again} of ${t.messages}` : 'none on record')
  const rows = (l) => l.map((t) => fold(t.id, t.text ?? 'not shown: it holds something that must not be written down', [h('span', {}, plural(t.times, 'time')), h('span', {}, t.meant)], [pairs([['Reference', h('span', { class: 'id' }, t.id)], ['When', `on ${plural(t.units, 'session day')}, the latest ${day(t.last)}`], ['Because', t.why], ['Next', t.next]])]))
  return [head('Prompt debt', 'What you had to say more than once, counted in the session records of this computer. No text of it is stored.'),
    part('The numbers', null, facts([['Messages', d.messages, `in ${d.days} days`, true], ['Repeated or corrected', d.again, null, true], ['Only answered a question', d.answers, null, true], ['Last 30 days', rate(d.trend.now)], ['The 30 before', rate(d.trend.before)], ['Days without a repetition', d.prevented === null ? 'not measured' : `at least about ${d.prevented}`, 'going by the rate before']])),
    part('Said again and again', 'Nothing here becomes a rule without your yes.', d.list.length ? rows(d.list) : empty('Nothing came back often enough.')),
    d.kinds.length > 0 && part('Kinds of correction', null, table(['Kind', '#Times', 'What it points to'], d.kinds.map((k) => [k.kind, k.times, k.advice ?? 'too few to say']))),
    d.wishes.length > 0 && part('Wishes and what they did', 'Days of sessions on which it was said, before and after it was kept. A sign, no proof: the work differs as well.', table(['Wish', 'Applies to', 'Until', '#Before', '#After', 'Result'], d.wishes.map((w) => [w.lesson, w.when.join(', '), w.until ? day(w.until) : '–', `${w.before.hit}/${w.before.units}`, `${w.after.hit}/${w.after.units}`, w.over ? 'its time is over' : w.word]))),
    d.limits.length + d.conflicts.length > 0 && part('Yours to decide', 'However often it is said, it loosens no check, question or limit.', [rows(d.limits), said(d.conflicts.map((x) => `“${x.older}” and “${x.newer}”: ${x.say}`))])]
}
function experiments(d) {
  return [head('Experiments', 'Two ways of working on the same tasks, with a measure fixed beforehand. "Not settled" is a result: the numbers were too small.'),
    d.open && part('Running', d.open.objective, h('p', {}, `${d.open.done} of ${d.open.jobs} jobs done, round ${d.open.round}, since ${clock(d.open.started)}.`)),
    part('Results', null, d.list.length ? d.list.map((e) => fold(e.id, e.name ?? e.objective, [h('span', {}, e.kind), state(e.verdict)], [h('p', {}, e.objective), pairs([['Supposed', e.hypotheses], ['Because', e.why], ['Decision', e.decision && { keep: 'keep it', reject: 'leave it', open: 'none' }[e.decision]], ['When', clock(e.at)]]),
      e.metrics.length > 0 && table(['Measure', '#With', '#Without', '#Pairs', 'Verdict', '#Chance'], e.metrics.map((m) => [m.name, number(m.with), number(m.without), m.n, state(m.word), m.chance])), e.metrics.length > 0 && h('p', { class: 'note' }, 'Chance: how often a difference this large would appear if both ways were equally good.')])) : empty('No experiment was made here. They cost real work, so they are only made when a question deserves it.', 'node .ai-kit/experiment.mjs form')),
    d.trend.length > 0 && part('How the work has changed', null, said(d.trend)), d.methods.length > 0 && part('Ways that were compared', null, said(d.methods)),
    d.loops.length > 0 && part('Measured improvements', null, table(['Goal', '#From', '#To', '#Rounds', 'When'], d.loops.map((l) => [l.goal, l.from, l.to, l.rounds, clock(l.at)])))]
}
function analytics(d) {
  const t = d.totals
  const u = d.used
  const min = (ms) => span(ms / 60_000)
  return [head('Analytics', 'Only what was recorded or measured. What nobody measured is said to be so.'),
    part('Tasks', null, facts([['Kept', t.tasks ? share(t.done, t.tasks) : 'not measured', 'finished tasks', true], ['At the first try', t.tasks ? share(t.first, t.tasks) : 'not measured', 'finished tasks', true], ['Dropped', t.tasks || t.rejected ? t.rejected : 'not measured', null, true], ['Waited for you', t.tasks || t.waited ? t.waited : 'not measured', 'tasks that needed a decision', true]]),
      d.weeks.length > 0 ? [h('h3', { at: { 'margin-top': '24px' } }, 'By week'), weekly(d.weeks), fold('weeks', 'The numbers', [], table(['Week from', '#Kept', '#First try', '#Given up', '#Minutes'], d.weeks.map((w) => [w.from, w.done, w.first, w.blocked, w.minutes])))] : h('p', { class: 'note' }, 'A chart by week appears with the first finished task.')),
    d.sizes.length > 0 && part('Expected and real time', 'Each point is a task. Above the line it took longer than expected.', guesses(d.sizes), fold('sizes', 'The numbers', [], table(['Task', '#Expected', '#Took', 'Result'], d.sizes.map((x) => [x.title, x.expected, x.minutes, state(x.state)])))),
    d.kinds.length > 0 && part('By kind', null, table(['Kind', '#Tasks', '#Kept', '#First try', '#Half within (min)'], d.kinds.map((k) => [k.kind, k.tasks, k.done, k.first, k.minutes]))),
    part('Checks', null, d.checks.runs ? [h('p', {}, `${plural(d.checks.runs, 'run')} took ${span(d.checks.seconds / 60)}${d.checks.saved ? `; ${span(d.checks.saved / 60)} were not spent again on identical content` : ''}.`), table(['Check', '#Seconds, usually', '#Runs', '#Failed'], d.checks.list.map((x) => [x.name, x.seconds, x.runs, x.fails]))] : h('p', { class: 'note' }, 'Not measured: no check has run through the kit here.')),
    part('Tokens and time in sessions', u ? `${plural(u.sessions, 'session')} of the last ${u.days} days, from the app's own records. Their format is not documented, so this is a sign and no bill.` : null, u ? [facts([['Tokens written', number(u.output), null, true], ['Tokens read anew', number(u.input), 'without what was cached', true], ['Written by agents', number(u.agents), null, true], ['Failed calls', share(u.failed, u.calls), null, true]]), split([{ name: 'the model', value: u.model, text: min(u.model) }, { name: 'commands', value: u.tools, text: min(u.tools) }]), h('p', { class: 'note' }, `Waiting for a person took ${min(u.person)} and is not in the bar.`), u.habits.length > 0 && said(u.habits.map((x) => `${x.text} (${x.sessions} of ${x.of} sessions)`))] : h('p', { class: 'note' }, 'Not measured: there are no session records for this folder.')),
    part('Autonomous sessions', null, d.autopilot.length ? table(['Ended', 'Mode', '#Minutes', '#Kept', '#Given up', '#Rejected', '#Lines', 'Because'], d.autopilot.map((r) => [clock(r.at), RUNS[r.mode] ?? r.mode, r.minutes, r.done, r.blocked, r.rejected, r.lines, r.stop])) : h('p', { class: 'note' }, 'None has ended yet.'))]
}
function capabilities(d) {
  const count = (s) => d.list.filter((x) => x.state === s).length
  return [head('Capabilities', `${count('in use')} in use, ${count('ready')} ready, ${count('limited')} switched off in part, ${count('not installed')} not installed.`),
    h('p', { class: 'note' }, '"In use" means there are records of its use in this project. "Experimental" means its benefit is not shown yet. An effect is only named where records show one.'),
    d.list.map((c) => fold(c.id, [h('strong', {}, c.name), h('div', { class: 'note' }, c.purpose)], [c.experimental && h('span', {}, 'experimental'), state(c.state)], [pairs([
      ['Phase', c.phase], ['Component', c.component ?? 'always installed'], ['Limited because', c.off], ['Needs', c.needs.map((n) => d.list.find((x) => x.id === n)?.name ?? n).join(', ')], ['Used', c.used === null ? 'not counted' : c.used ? `${plural(c.used, 'record')}${c.last ? `, the latest ${day(c.last)}` : ''}` : 'never in this project'],
      ['Effect shown here', c.effect ?? 'none measured'], ['Not proven', c.uncertain]]), c.commands.map(command)]))]
}
function settings(d) {
  const show = (v) => (v === null ? 'none' : Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'string' ? x : x?.name ?? JSON.stringify(x))).join(', ') : 'empty') : typeof v === 'object' ? (Object.keys(v).length ? JSON.stringify(v) : 'empty') : String(v))
  return [head('Settings and permissions', 'To read, not to change: a page must not be able to widen what the kit may do.'),
    d.wrong.length > 0 && part('To repair', 'Until then the usual values are shown below.', said(d.wrong)),
    part('Never done by itself', null, said(d.closed)),
    part('Settings', null, h('p', { class: 'note' }, 'Yours are in ', h('code', {}, d.file), ', their meaning is in ', h('code', {}, '.ai-kit/README.md'), '.'),
      filtered('settings', d.rows, { by: (r) => (r.own ? 'in your file' : 'usual value'), pick: 'All settings', find: (r) => `${r.name} ${show(r.value)}`, draw: (r) => fold(r.name, h('code', {}, r.name), [h('span', {}, show(r.value).length > 60 ? `${show(r.value).slice(0, 60)}…` : show(r.value)), r.own && h('span', {}, 'in your file')], pairs([['Now', show(r.value)], ['Usual', show(r.usual)]])) })),
    part('Hooks', 'Scripts that Claude Code runs by itself; they hold the limits.', d.hooks.length ? table(['Event', 'For', '#Scripts'], d.hooks.map((x) => [x.event, x.matcher, x.count])) : empty('No hook is active here, so nothing is guarded.'))]
}
/** name of the page: [title, the part of the data it needs, how it is drawn] */
export const DETAILS = {
  overview: ['Overview', 'now', overview], session: ['Autonomous session', 'now', session], tasks: ['Tasks', 'tasks', tasks], agents: ['Agents', 'agents', agents], project: ['Project', 'project', project], improvement: ['Self-improvement', 'improvement', improvement],
  skills: ['Skills', 'skills', skills], memory: ['Memory', 'memory', memory], debt: ['Prompt debt', 'debt', debt], experiments: ['Experiments', 'experiments', experiments], analytics: ['Analytics', 'analytics', analytics], capabilities: ['Capabilities', 'capabilities', capabilities], settings: ['Settings and permissions', 'settings', settings],
}
