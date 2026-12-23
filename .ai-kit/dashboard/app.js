// Five simple pages: what is the AI doing, what did it find, what did it finish, what did it learn, what may it do.
// Nobody has to know how the kit works inside to use them; everything else is one step further, under Settings.
import { DETAILS } from '/advanced.js'
import { h } from '/charts.js'
import { act, api, date, door, get, had, of, picture, spoken, toast } from '/data.js'
import { at, command, fold, language, pairs, say, speak } from '/ui.js'
import { LANGUAGES } from '/words.js'

const $ = (id) => document.getElementById(id)
const PAGES = { home: 'now', discoveries: 'discoveries', history: 'tasks', learning: 'memory', settings: 'now' }
const link = (page, text) => h('a', { href: `#${at.project}/${page}` }, text)
const title = (text, lead) => [h('h1', {}, text), lead && h('p', { class: 'lead' }, lead)]
const block = (name, ...inside) => h('section', {}, h('h2', {}, name), inside)
const labelled = (name, text) => text && [h('h3', {}, name), h('p', {}, text)]
/** Something the page can only prepare: the words to paste, and why. */
const paste = (why, line) => h('div', { class: 'paste' }, h('p', {}, why), command(line))
/** Asks for a second part of the data and puts it into place when it is there. */
function later(part, draw) {
  const holder = h('div', {})
  const fill = (d) => holder.replaceChildren(...[draw(d)].flat(9).filter(Boolean))
  if (had(part)) fill(had(part)); else holder.append(h('p', { class: 'quiet' }, say.loading))
  get(part).then((a) => fill(a.data)).catch(() => { if (!had(part)) holder.replaceChildren(h('p', { class: 'quiet' }, say.error)) })
  return holder
}

/* ---------- Home ---------- */

const wish = { meant: null, goal: '', minutes: 60, far: null, folder: '', part: false, agreed: false, sent: false }
function sentence(d) {
  // The time is chosen below. One typed at the end of the sentence would be a second one.
  const goal = (wish.goal.trim().replace(/[\s,]*(?:for\s+)?(?:\d+(?:[.,]\d+)?|an?|half an|one|two|three|bir|iki|üç|yarım)\s*(?:h|hours?|min(?:ute)?s?|saat|dakika|dk)[\s.]*$/i, '') || say.askEmpty).replace(/[\s.]+$/, '').replace(/\s+/g, ' ')
  const m = wish.minutes
  const long = language.now === 'tr' ? `, ${m % 60 ? `${m} dakika` : `${m / 60} saat`}` : ` for ${m % 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? '' : 's'}`}`
  const limits = [wish.far !== d.start.mode && `mode ${wish.far}`, wish.part && wish.folder.trim() && `only in ${wish.folder.trim().replace(/\/+(\*\*)?$/, '')}/**`].filter(Boolean)
  return `/improve ${goal}${long}${limits.length ? ` (limits: ${limits.join(', ')})` : ''}`
}
/** The words go to Claude Code as they were written. Only a run by itself needs its command, because only the owner can start one. */
const asTyped = () => { const text = wish.goal.trim().replace(/\s+/g, ' '); return wish.meant.wishes.some((w) => w.act === 'run') ? `/improve ${text}` : text }
async function understand(goal, note) {
  wish.goal = goal
  if (!goal.trim()) { note.textContent = say.sayFirst; return }
  note.textContent = say.loading
  try { wish.meant = await api(of('/api/intent'), { text: goal }); door.reload(true, true); scrollTo(0, 0) } catch { note.textContent = say.error }
}
function meant() {
  const m = wish.meant
  const note = h('p', { class: 'quiet', role: 'status' })
  const heavy = (list) => list.map((x) => say.heavy[x]).join(', ')
  const change = h('button', { type: 'button', class: 'plain', onclick: () => { wish.meant = null; door.reload(true, true) } }, say.change)
  return [
    title(say.understood),
    h('ul', { class: 'lines' }, m.wishes.map((w) => h('li', {}, h('strong', {}, say.acts[w.act] ?? w.say), m.wishes.length > 1 && h('p', {}, `“${w.say}”`), w.about && h('p', {}, say.about(w.about)), !w.sure && h('p', { class: 'quiet' }, say.unsure)))),
    h('p', {}, m.wishes.some((w) => w.changes) ? say.mayChange : say.mayRead, ' ', m.yes.length ? say.named(heavy(m.yes)) : say.notNamed, ' ', m.not.length > 0 && say.forbidden(heavy(m.not))),
    m.known.length > 0 && labelled(say.keepsInMind, m.known.join(' · ')),
    m.ask ? block(m.ask.why === 'which' ? say.askWhich : say.askWhat, m.ask.choice.length > 0 && h('div', { class: 'actions' }, m.ask.choice.map((x) => h('button', { type: 'button', onclick: () => understand(`${wish.goal.trim().replace(/[\s.!?]+$/, '')}: ${x}`, note) }, x))), h('div', { class: 'actions' }, change), note)
      : m.wishes.every((w) => w.act === 'thanks') ? change : [paste(say.pasteThis, asTyped()), h('p', { class: 'quiet' }, say.pasteWhy), change],
  ]
}
function begin(d) {
  const s = d.start
  const may = s.mode === 'discovery' ? ['discovery'] : ['discovery', s.mode]
  if (!may.includes(wish.far)) wish.far = s.mode
  const again = () => door.reload(true, true)
  if (wish.sent) return [title(say.pasteTitle), paste(wish.copied ? say.paste : say.pasteBy, sentence(d)), h('p', { class: 'waiting', role: 'status' }, say.waiting), h('p', { class: 'quiet' }, say.pasteWhy), h('button', { type: 'button', class: 'plain', onclick: () => { wish.sent = false; again() } }, say.change)]
  if (wish.meant) return meant()
  const times = [...new Set([30, 60, 180, 300, s.longest].filter((m) => m <= s.longest))].sort((a, b) => a - b)
  if (!times.includes(wish.minutes)) wish.minutes = times[Math.min(1, times.length - 1)]
  const radio = (name, value, now, label, more, set) => h('label', { class: 'choice' }, h('input', { type: 'radio', name, checked: value === now, 'data-id': `${name}-${value}`, onchange: () => { set(value); wish.agreed = false; again() } }), h('span', {}, label, more && h('small', {}, more)))
  const agree = say.agree({ discovery: say.agreeLook, autonomous: say.agreeBuild, assisted: say.agreeYes }[wish.far], wish.part && wish.folder.trim() ? (language.now === 'tr' ? `“${wish.folder.trim()}” içinde` : `in “${wish.folder.trim()}”`) : (language.now === 'tr' ? 'projenin tamamında' : 'in the whole project'))
  const yes = h('span', {}, agree)
  const why = h('p', { class: 'quiet', id: 'why-not', role: 'status' })
  const note = h('p', { class: 'quiet', role: 'status' })
  return [
    h('form', { class: 'begin', onsubmit: (e) => { e.preventDefault(); understand(wish.goal, note) } },
      h('h1', {}, h('label', { for: 'goal' }, say.ask)),
      !d.last && h('p', { class: 'lead' }, say.what),
      h('textarea', { id: 'goal', rows: 2, maxlength: 600, placeholder: say.askExample, 'data-id': 'goal', value: wish.goal, oninput: (e) => { wish.goal = e.target.value }, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.form.requestSubmit() } } }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'main' }, say.goAhead)), note),
    h('details', { class: 'small', 'data-id': 'alone' }, h('summary', {}, say.alone), h('form', { class: 'begin', onsubmit: async (e) => {
      e.preventDefault()
      if (wish.part && !wish.folder.trim()) { why.textContent = say.folderNeeds; return }
      if (!wish.agreed) { why.textContent = say.startNeeds; return }
      // The words go to the clipboard, nothing else happens here: only the owner begins work, where they are asked.
      try { await navigator.clipboard.writeText(sentence(d)); wish.copied = true } catch { wish.copied = false }
      wish.sent = true
      again()
      scrollTo(0, 0)
    } },
    h('p', { class: 'quiet' }, say.aloneMore),
    h('fieldset', {}, h('legend', {}, say.howLong), h('div', { class: 'row' }, times.map((m) => h('label', { class: 'pill' }, h('input', { type: 'radio', name: 'time', checked: m === wish.minutes, 'data-id': `time-${m}`, onchange: () => { wish.minutes = m } }), h('span', {}, spoken(m)))))),
    h('fieldset', {}, h('legend', {}, say.howFar),
      radio('far', 'discovery', wish.far, say.lookOnly, say.lookOnlyMore, (v) => { wish.far = v }),
      s.mode === 'assisted' && radio('far', 'assisted', wish.far, say.buildYes, say.buildYesMore, (v) => { wish.far = v }),
      s.mode === 'autonomous' && radio('far', 'autonomous', wish.far, say.build, say.buildMore, (v) => { wish.far = v }),
      s.mode === 'discovery' && h('details', { class: 'small', 'data-id': 'allow' }, h('summary', {}, say.build), paste(say.locked, say.lockedSay))),
    h('fieldset', {}, h('legend', {}, say.where),
      radio('where', 'all', wish.part ? 'some' : 'all', say.everywhere, null, () => { wish.part = false }), radio('where', 'some', wish.part ? 'some' : 'all', say.onlyIn, null, () => { wish.part = true }),
      wish.part && h('input', { class: 'folder', 'aria-label': say.folder, placeholder: say.folder, 'data-id': 'folder', value: wish.folder, onchange: () => { wish.agreed = false; again() }, oninput: (e) => { wish.folder = e.target.value } })),
    h('label', { class: 'choice agree' }, h('input', { type: 'checkbox', checked: wish.agreed, 'data-id': 'agree', onchange: (e) => { wish.agreed = e.target.checked; why.textContent = '' } }), yes),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'main' }, say.start)), why)),
  ]
}
function running(r) {
  const now = r.tasks.find((t) => t.state === 'open')
  const done = r.tasks.filter((t) => t.state === 'done')
  const needs = r.tasks.filter((t) => t.needs)
  const name = { working: say.working, paused: say.paused, stopped: say.stopped, silent: say.silent, 'too old': say.expired }[r.state]
  const over = ['stopped', 'too old'].includes(r.state)
  return [
    h('p', { class: `now ${r.state === 'working' ? 'busy' : ''}` }, name, h('span', {}, r.time.left && !over ? say.left(spoken(r.time.left)) : say.worked(spoken(r.time.active)))),
    h('h1', {}, r.goal ?? say.noGoal),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': r.time.max, 'aria-valuenow': Math.round(r.time.active), 'aria-label': say.worked(spoken(r.time.active)) }, h('i', { at: { width: `${Math.min(100, 100 * r.time.active / r.time.max)}%` } })),
    r.state === 'paused' && paste(say.pausedSay, '/improve resume'), over && paste(say.endedSay, '/improve report'),
    !over && h('div', { class: 'actions' }, r.state !== 'paused' && act('pause', say.pause), act('halt', say.stop)),
    r.state !== 'paused' && !over && block(say.present, h('p', {}, now?.title ?? say.looking)),
    needs.length > 0 && block(say.waitsForYou, h('ul', { class: 'lines' }, needs.map((t) => h('li', {}, h('strong', {}, t.title), h('p', {}, t.needs))))),
    block(say.soFar, done.length ? h('ul', { class: 'lines' }, done.map((t) => h('li', {}, t.title))) : h('p', { class: 'quiet' }, say.nothingYet)),
  ]
}
function home(d) {
  if (d.run) { wish.sent = false; wish.meant = null }
  const l = d.last
  const count = (n, text) => (n ? text(n) : say.none)
  return [
    d.run ? running(d.run) : begin(d),
    d.health.some((x) => x.bad) && h('p', { class: 'notice' }, say.repair, ' ', link('settings', say.repairLink)),
    !d.run && !wish.sent && !wish.meant && l && block(say.last, h('p', {}, (l.mode === 'discovery' ? say.lastLook(l.goal ?? say.noGoal, spoken(l.minutes)) : say.lastText(l.goal ?? say.noGoal, spoken(l.minutes), l.tasks.filter((t) => t.state === 'done').length, l.tasks.filter((t) => ['blocked', 'rejected'].includes(t.state)).length)), ' ', link('history', say.history))),
    !wish.sent && !wish.meant && block(say.soFarHere, h('ul', { class: 'doors' },
      h('li', {}, link('discoveries', say.discoveries), later('discoveries', (x) => h('span', {}, count(x.list.filter((y) => y.about === 'product').length, say.foundN)))),
      h('li', {}, link('history', say.history), h('span', {}, count(d.counts.done, say.doneN))),
      h('li', {}, link('learning', say.learning), h('span', {}, count(d.counts.lessons, say.learnedN))))),
  ]
}

/* ---------- Discoveries ---------- */

const look = { about: 'product', find: '', show: 'open', area: '', proof: '', order: 'worth', most: 12 }
const GROUP = { open: ['open', 'accepted', 'blocked', 'candidate', 'experimental', 'evaluated'], done: ['done', 'active'], no: ['dismissed', 'outdated', 'rejected', 'deprecated'], later: ['deferred'] }
const REAL = ['reproduced', 'observed', 'code-supported']
/** Scripts name their findings by kind; the page says them in the reader's words. */
const naming = (x) => (x.about === 'kit' ? [say.own[x.kind] ?? x.title, x.text ?? x.title] : say.found[x.kind] ?? [x.title, x.text])
const stateText = (x) => (x.state === 'deferred' && x.until ? say.untilDay(date(x.until)) : say.state[x.state] ?? x.state)
function answer(x) {
  const holder = h('div', { class: 'answer' })
  const ask = (action) => {
    const why = h('input', { 'aria-label': say.reason, placeholder: say.reason, maxlength: 300 })
    const until = h('input', { type: 'date', 'aria-label': say.until })
    const note = h('p', { class: 'quiet', role: 'status' })
    holder.replaceChildren(h('form', { class: 'reason', onsubmit: async (e) => {
      e.preventDefault()
      if (!why.value.trim()) { note.textContent = say.needReason; why.focus(); return }
      await decide(x, action, { why: why.value, ...(until.value && action === 'defer' ? { until: until.value } : {}) }, note)
    } }, h('label', {}, say.reason, why), action === 'defer' && h('label', {}, say.until, until), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'main' }, say.send), h('button', { type: 'button', class: 'plain', onclick: buttons }, say.cancel)), note))
    why.focus()
  }
  const buttons = () => holder.replaceChildren(h('div', { class: 'actions' }, x.state !== 'accepted' && h('button', { type: 'button', class: 'main', onclick: () => { holder.replaceChildren(paste(say.yesSay, `node .ai-kit/discover.mjs accept ${x.id}`), h('button', { type: 'button', class: 'plain', onclick: buttons }, say.cancel)) } }, say.yes), x.state !== 'deferred' && h('button', { type: 'button', onclick: () => ask('defer') }, say.notNow), h('button', { type: 'button', onclick: () => ask('dismiss') }, say.no)))
  buttons()
  return holder
}
async function decide(x, action, more, note) {
  try { await api(of('/api/decide'), { id: x.id, action, ...more }); toast(say.copied && ({ dismiss: say.state.dismissed, defer: say.state.deferred, low: say.lastOne, normal: say.normal }[action])); await door.reload(true) } catch (error) { if (note) note.textContent = error.message; else toast(error.message) }
}
function outcome(x) {
  const last = x.work.at(-1)
  if (x.about === 'kit') return x.measured ? `${say.measure}: ${x.measured}` : say.noMeasure
  if (x.state === 'blocked') return say.failed(x.why ?? '–')
  if (x.state !== 'done' && !last) return ['dismissed', 'outdated'].includes(x.state) ? null : say.notDone
  if (x.came?.is) return say.came[x.came.is](x.came.saw)
  if (last?.useful) return last.useful.seen ? say.gave(last.useful.text) : say.later(last.useful.text.replace(/^\s*later\W*/i, ''))
  return x.state === 'done' ? say.notMeasured : say.notDone
}
function discovery(x) {
  const [name, more] = naming(x)
  const kit = x.about === 'kit'
  const text = x.spec && h('details', { class: 'small', 'data-id': `spec-${x.id}`, ontoggle: async (e) => { const el = e.target; if (!el.open || el.full) return; el.full = true; const pre = h('pre', {}, say.loading); el.append(pre); try { pre.textContent = (await get('spec', x.id)).data.text } catch (error) { pre.textContent = error.message; el.full = false } } }, h('summary', {}, say.readTask))
  return h('li', {}, fold(x.id, [h('strong', {}, name), h('span', { class: 'sub' }, more === name ? null : more, say.found[x.kind] && x.files[0] && [' ', h('code', {}, x.files[0])])], h('span', { class: `status ${x.state}` }, stateText(x)), () => [
    x.solution && labelled(say.idea, x.solution), x.who && labelled(say.forWhom, x.who),
    h('h3', {}, say.why), h('p', {}, kit ? say.gradeSelf : say.grade[x.grade] ?? say.grade['code-supported'], '.', x.ratings?.value ? ` ${say.useful[x.ratings.value]}, ${say.work[x.ratings.effort]} (${say.estimate}).`.replace(/^ ./, (c) => c.toLocaleUpperCase(language.now)) : null), !say.found[x.kind] && !kit && x.evidence.length > 0 && h('ul', { class: 'said' }, x.evidence.slice(0, 3).map((e) => h('li', {}, e.says ?? e.text ?? e.ref))), x.pictures.map((p) => h('figure', {}, picture(p, name))),
    x.state === 'done' && [labelled(say.others, [x.instead, ...x.options].filter(Boolean).join(' · ') || null), labelled(say.expected, x.success)],
    labelled(say.after, outcome(x)), x.came?.misjudged && labelled(say.nextTime, say.misjudged[x.came.misjudged]),
    x.state === 'done' && x.success && !x.came?.is && paste(say.tellWorth, say.worthSay(name, x.id)), ['dismissed', 'deferred', 'rejected', 'outdated'].includes(x.state) && labelled(say.decidedWhy, x.gone ?? x.why),
    x.spec && answer(x), x.command && command(x.command),
    h('details', { class: 'small', 'data-id': `more-${x.id}` }, h('summary', {}, say.details), pairs([
      [say.origin, [x.at ? date(x.at) : say.unknownDay, x.from?.run ? say.originRun(x.from.goal ?? say.noGoal) : x.from ? say.originTalk : kit ? null : say.originScript].filter(Boolean).join(', ')],
      [say.topic, say.area[x.area]], ['', kit || !say.found[x.kind] ? null : x.title], [say.sources, x.evidence.map((e) => [e.ref && h('code', {}, e.ref), e.ref && ' ', e.text, e.says && ` (${e.says})`])], [say.external, x.outside.map((o) => `${o.is}: ${o.text}${o.source ? ` ${o.source}` : ''}`)],
      ...(x.state === 'done' ? [] : [[say.others, [x.instead, ...x.options].filter(Boolean)], [say.worthIf, x.success]]), [say.without, x.nothing], [say.mustNot, x.mustNot], [say.unknown, [x.unsure, ...x.assumes, x.test].filter(Boolean)],
      [say.ratings, x.ratings?.value ? `${x.ratings.value} · ${x.ratings.impact} · ${x.ratings.innovation} · ${x.ratings.technical} · ${x.ratings.effort} / 5 (${language.now === 'tr' ? 'yarar, etki, yenilik, teknik, iş; tahmin' : 'use, reach, novelty, technical, work; estimates'})` : null], [say.risk, x.risk], [say.score, x.score],
      [say.files, x.files.join(', ')], [say.commits, x.work.flatMap((w) => w.commits).join(', ')], [say.checks, x.work.at(-1)?.checked && String(x.work.at(-1).checked)],
    ]), text, x.spec && h('div', { class: 'actions' }, x.wanted !== 'high' && h('button', { type: 'button', class: 'plain', onclick: (e) => e.target.replaceWith(paste(say.yesSay, `node .ai-kit/discover.mjs prefer ${x.id} high`)) }, say.first), h('button', { type: 'button', class: 'plain', onclick: () => decide(x, x.wanted ? 'normal' : 'low', {}) }, x.wanted ? say.normal : say.lastOne))),
  ]))
}
/** Everything at once: the page writes the sentence, the owner sends it and is asked once more there. */
function everything(t) {
  const holder = h('div', { class: 'answer' })
  const shut = () => holder.replaceChildren(h('div', { class: 'actions' }, h('button', { type: 'button', class: 'main', 'data-id': 'do-all', onclick: open }, say.doAll(t.ids.length))))
  const open = () => holder.replaceChildren(
    paste(say.doAllHow, say.doAllSay(t.ids.length, t.hours, t.ids.join(' '))),
    h('p', { class: 'quiet' }, [say.doAllThen, t.risky > 0 && say.doAllRisky(t.risky), !t.fits && say.doAllLong(t.hours), t.looksOnly && say.doAllLooks].filter(Boolean).join(' ')),
    h('button', { type: 'button', class: 'plain', onclick: shut }, say.cancel))
  shut()
  return holder
}
const SORT = { worth: null, new: (x) => Date.parse(x.at ?? x.decided ?? 0) || 0, value: (x) => x.ratings?.value ?? 0, idea: (x) => x.ratings?.innovation ?? 0, effort: (x) => -(x.ratings?.effort ?? 9) }
function discoveries(d) {
  const list = h('ul', { class: 'found' })
  const more = h('div', { class: 'actions' })
  const fill = () => {
    const words = look.find.toLocaleLowerCase(language.now).split(/\s+/).filter(Boolean)
    let hits = d.list.filter((x) => x.about === look.about && (!look.show || GROUP[look.show].includes(x.state)) && (!look.area || x.area === look.area) && (!look.proof || (look.proof === 'real') === REAL.includes(x.grade ?? '')) && words.every((w) => [...naming(x), x.title, x.text, x.solution, x.id, ...x.files].join(' ').toLocaleLowerCase(language.now).includes(w)))
    if (SORT[look.order]) hits = hits.slice().sort((a, b) => SORT[look.order](b) - SORT[look.order](a))
    list.replaceChildren(...hits.slice(0, look.most).map(discovery))
    if (!hits.length) list.append(h('li', { class: 'none' }, d.list.some((x) => x.about === look.about) ? say.nothingFits : [h('p', {}, say.foundNothing), look.about === 'product' && paste(say.foundHow, say.foundSay)]))
    more.replaceChildren(...(hits.length > look.most ? [h('button', { type: 'button', onclick: () => { look.most += 30; fill() } }, say.moreN(hits.length - look.most))] : []))
  }
  const pick = (key, label, options) => h('label', {}, h('span', {}, label), h('select', { 'data-id': `look-${key}`, onchange: (e) => { look[key] = e.target.value; look.most = 12; fill() } }, options.map(([v, text]) => h('option', { value: v, selected: v === look[key] }, text))))
  const tab = (about, text) => h('button', { type: 'button', 'aria-pressed': String(look.about === about), 'data-id': `about-${about}`, onclick: () => { look.about = about; look.area = ''; look.most = 12; door.reload(true, true) } }, text)
  const areas = d.areas.map((a) => [a, d.list.filter((x) => x.area === a)]).filter(([, l]) => l.length)
  fill()
  return [
    title(say.discoveries, look.about === 'kit' ? say.itselfLead : say.discoveriesLead),
    h('div', { class: 'tabs' }, tab('product', say.product), tab('kit', say.itself)),
    look.about === 'product' && d.together?.ids.length > 1 && everything(d.together),
    h('div', { class: 'finder' }, h('label', { class: 'grow' }, h('span', {}, say.search), h('input', { type: 'search', 'data-id': 'look-find', value: look.find, oninput: (e) => { look.find = e.target.value; look.most = 12; fill() } })), pick('show', say.show, [['open', say.openOnes], ['done', say.doneOnes], ['later', say.laterOnes], ['no', say.noOnes], ['', say.all]])),
    h('details', { class: 'small', 'data-id': 'more-filters' }, h('summary', {}, say.moreFilters), h('div', { class: 'finder' }, look.about === 'product' && pick('area', say.topic, [['', say.allAreas], ...areas.filter(([a]) => a !== 'Self-improvement').map(([a, l]) => [a, `${say.area[a]} (${l.length})`])]), pick('proof', say.proof, [['', say.any], ['real', say.proven], ['guess', say.guesses]]), pick('order', say.order, [['worth', say.byWorth], ['new', say.byNew], ['value', say.byValue], ['idea', say.byIdea], ['effort', say.byEffort]]))),
    list, more,
    areas.length > 0 && h('details', { class: 'small', 'data-id': 'time' }, h('summary', {}, say.overTime), h('p', { class: 'quiet' }, say.overTimeLead), grid([say.topic, say.foundWord, say.doneWord, say.noWord, say.seenWord], areas.map(([a, l]) => [say.area[a], l.length, l.filter((x) => GROUP.done.includes(x.state)).length, l.filter((x) => ['dismissed', 'rejected'].includes(x.state)).length, l.filter((x) => (x.came?.is ? x.came.is !== 'no' : x.work.at(-1)?.useful?.seen)).length])),
      d.months.length > 0 && grid(['', say.foundWord, say.doneWord, say.noWord, say.seenWord], d.months.map((m) => [new Date(`${m.from}-01`).toLocaleDateString(language.now, { month: 'long', year: 'numeric' }), m.found, m.kept, m.rejected, m.seen]))),
  ]
}
const grid = (heads, rows) => h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x, i) => h('td', { class: i ? 'num' : null }, x)))))))

/* ---------- Work history ---------- */

const pictures = (t) => t.pictures.map((p) => h('div', { class: 'pictures' }, [[say.before, p.before], [say.afterwards, p.after]].map(([w, name]) => h('figure', {}, picture(name, `${w}: ${t.title}`), h('figcaption', {}, w)))))
const inside = (t) => h('details', { class: 'small', 'data-id': `t-${t.id}` }, h('summary', {}, say.details), pairs([[say.origin, date(t.at)], [say.files, t.files.join(', ')], [say.commits, t.commits.join(', ')], [say.risk, t.level], [say.howLong, t.minutes === null ? null : spoken(t.minutes)], [say.others, t.tries.map((x) => `${x.did ?? ''}${x.failed ? ` – ${x.failed}` : ''}`)]]))
function history(d) {
  const done = d.list.filter((t) => t.state === 'done')
  const aside = d.list.filter((t) => ['blocked', 'rejected'].includes(t.state))
  const change = (t) => h('li', {}, h('p', { class: 'day' }, date(t.at)), h('h2', {}, t.title), t.idea && [h('p', {}, h('b', {}, `${say.wasBefore}: `), t.idea.problem), h('p', {}, h('b', {}, `${say.isNow}: `), t.idea.solution)], (t.came?.is || t.useful) && h('p', {}, t.came?.is ? say.came[t.came.is](t.came.saw) : t.useful.seen ? say.gave(t.useful.text) : say.later(t.useful.text.replace(/^\s*later\W*/i, ''))), pictures(t), inside(t))
  const shown = (n) => h('ol', { class: 'story' }, done.slice(0, n).map(change))
  const holder = h('div', {}, shown(8))
  return [
    title(say.history, say.historyLead),
    done.length ? holder : h('p', { class: 'quiet' }, say.historyNone),
    done.length > 8 && h('div', { class: 'actions' }, h('button', { type: 'button', onclick: (e) => { holder.replaceChildren(shown(done.length)); e.target.remove() } }, say.moreN(done.length - 8))),
    aside.length > 0 && block(say.aside, h('p', { class: 'quiet' }, say.asideLead), h('ul', { class: 'lines' }, aside.slice(0, 20).map((t) => h('li', {}, h('strong', {}, t.title), t.why && h('p', {}, t.why), t.needs && h('p', {}, h('b', {}, `${say.needs}: `), t.needs), inside(t))))),
    d.sessions.length > 0 && h('details', { class: 'small', 'data-id': 'sessions' }, h('summary', {}, say.sessions), h('ul', { class: 'lines' }, d.sessions.map((r) => h('li', {}, `${date(r.at)}: ${say.sessionText(spoken(r.minutes), r.done)}`)))),
  ]
}

/* ---------- Learning ---------- */

/** What the owner had to say more than once, and whether that gets less. */
function repeated(x) {
  if (!x.read) return h('p', { class: 'quiet' }, say.repeatedOff)
  if (!x.messages) return h('p', { class: 'quiet' }, say.repeatedNone)
  const quiet = (t) => h('p', { class: 'quiet' }, t)
  const rows = (l, draw) => h('ul', { class: 'lines' }, l.map((y) => h('li', {}, draw(y))))
  const one = (t) => [h('strong', {}, `“${t.text}”`), quiet(`${say.saidTimes(t.times, t.units)} · ${say.cause[t.cause] ?? t.why}`),
    ['unwritten', 'temporary'].includes(t.cause) && h('details', { class: 'small', 'data-id': `d-${t.id}` }, h('summary', {}, t.cause === 'temporary' ? say.keepFor : say.keepIt), h('p', {}, t.cause === 'temporary' ? say.keepUntil : say.keepSay), command(say.keepLine(t.text)))]
  const yours = [...x.limits.filter((t) => t.text).map((t) => [h('strong', {}, `“${t.text}”`), quiet(`${say.saidTimes(t.times, t.units)} · ${say.cause.limit}`)]), ...x.conflicts.map((k) => [h('strong', {}, `“${k.older}” / “${k.newer}”`), quiet(say.clash)]), ...(x.answers ? [[say.answered(x.answers)]] : [])]
  return [
    h('p', {}, say.repeatedSum(x.messages, x.days, x.again)),
    x.list.length ? [rows(x.list.slice(0, 5), one), x.list.length > 5 && h('details', { class: 'small', 'data-id': 'repeated' }, h('summary', {}, say.moreN(x.list.length - 5)), rows(x.list.slice(5), one))] : quiet(say.repeatedClear),
    x.kinds.length > 0 && [h('h3', {}, say.kindsOf), rows(x.kinds, (k) => `${say.kind[k.kind] ?? k.kind}: ${say.nTimes(k.times)}`)],
    x.wishes.length > 0 && [h('h3', {}, say.wishes), rows(x.wishes, (w) => [h('strong', {}, w.lesson), quiet(w.over ? say.wishOver : say.effect[w.word](w.before, w.after))])],
    h('h3', {}, say.spared), quiet(x.prevented === null ? say.sparedUnknown : say.sparedN(x.prevented)),
    yours.length > 0 && [h('h3', {}, say.yours), rows(yours, (y) => y)],
  ]
}
function learning(d) {
  const lessons = d.list
  return [
    title(say.learning, say.learningLead),
    block(say.keeps, lessons.length ? h('ul', { class: 'lines' }, lessons.slice(0, 40).map((l) => h('li', {}, h('strong', {}, l.lesson), h('p', { class: 'quiet' }, [l.kind === 'preference' ? say.wish : say.experience, l.outdated ? say.outdated : l.usage?.helped ? say.helped(l.usage.helped) : l.usage?.given ? null : say.notHelped].filter(Boolean).join(' · ')), l.why && l.kind !== 'preference' && h('details', { class: 'small', 'data-id': `l-${l.id}` }, h('summary', {}, say.why), h('p', {}, l.why))))) : paste(say.keepsNone, say.keepsSay)),
    block(say.repeated, later('debt', repeated)),
    later('improvement', (x) => {
      const used = x.items.filter((i) => ['active', 'experimental', 'evaluated', 'deprecated'].includes(i.state))
      // One line for each kind: ten places with the same weakness are one thing to know.
      const noticed = x.weaknesses.filter((w, i, all) => all.findIndex((y) => y.kind === w.kind) === i).map((w) => ({ ...w, tasks: Math.max(...x.weaknesses.filter((y) => y.kind === w.kind).map((y) => y.tasks || 0)) }))
      return [
        block(say.changed, used.length ? h('ul', { class: 'lines' }, used.map((i) => h('li', {}, h('strong', {}, say.own[i.kind] ?? i.kind), h('p', {}, i.what), h('p', { class: 'quiet' }, `${say.state[i.state] ?? i.state} · ${i.tasks ? `${say.inTasks(i.tasks)} · ` : ''}${i.result?.with && i.state !== 'experimental' ? `${say.measure}: ${i.result.text}` : say.noMeasure}`), i.rollback && h('details', { class: 'small', 'data-id': `r-${i.id}` }, h('summary', {}, say.details), h('p', {}, say.undo), command(i.rollback))))) : h('p', { class: 'quiet' }, say.changedNone)),
        block(say.noticed, x.weaknesses.length ? [h('ul', { class: 'lines' }, noticed.slice(0, 5).map((w) => h('li', {}, h('strong', {}, say.own[w.kind] ?? w.kind), h('p', { class: 'quiet' }, w.tasks ? say.inTasks(w.tasks) : w.what)))), h('p', { class: 'quiet' }, say.trying)] : h('p', { class: 'quiet' }, say.noticedNone)),
      ]
    }),
    later('evolution', (x) => {
      const rows = (l, draw) => h('ul', { class: 'lines' }, l.map((y) => h('li', {}, draw(y))))
      const proved = x.parts.filter((p) => ['shown', 'weak', 'mixed'].includes(p.standing))
      const unproved = x.parts.filter((p) => p.standing === 'unproven').length
      const [asked, answered] = [x.questions.filter((q) => ['open', 'planned'].includes(q.state)), x.questions.filter((q) => q.state === 'closed')]
      const tries = x.questions.flatMap((q) => q.hypotheses.filter((y) => y.to !== null))
      const tried = (l) => rows(l, (y) => [h('strong', {}, y.how), h('p', { class: 'quiet' }, `${say.tested[y.state] ?? y.state} · ${say.fromTo(y.from, y.to, y.n)}`)])
      return [
        block(say.canDo, proved.length ? rows(proved, (p) => [h('strong', {}, say.able[p.id] ?? p.name), h('p', { class: 'quiet' }, `${say.standing[p.standing]} · ${say.ofN(p.hit, p.n)}`)]) : null, h('p', { class: 'quiet' }, say.unproved(unproved))),
        x.gaps.length > 0 && block(say.fallsShort, rows(x.gaps.slice(0, 5), (g) => [h('p', {}, g.what), g.aside && h('p', { class: 'quiet' }, say.aboutMeasure)])),
        block(say.asks, asked.length ? rows(asked, (q) => [h('strong', {}, q.question), h('p', { class: 'quiet' }, say.because(q.because))]) : h('p', { class: 'quiet' }, say.asksNone)),
        tries.length > 0 && block(say.triedOut, tried(tries), h('p', { class: 'quiet' }, say.notInUse)),
        answered.length > 0 && block(say.answered, rows(answered, (q) => [h('strong', {}, q.learned), h('p', { class: 'quiet' }, say.costMin(q.minutes))])),
      ]
    }),
    block(say.efficiency, later('analytics', (x) => h('p', { class: x.totals.tasks ? null : 'quiet' }, x.totals.tasks ? say.firstTry(x.totals.first, x.totals.tasks) : say.noEfficiency))),
  ]
}

/* ---------- Settings ---------- */

function settings(d) {
  const s = d.start
  const bad = d.health.filter((x) => x.bad)
  return [
    title(say.settings, say.settingsLead),
    block(say.language, h('div', { class: 'row' }, Object.entries(LANGUAGES).map(([k, name]) => h('label', { class: 'pill' }, h('input', { type: 'radio', name: 'language', checked: k === language.now, onchange: () => { speak(k); shell(); door.reload(true, true) } }), h('span', { lang: k }, name))))),
    block(say.mayDo, h('ul', { class: 'lines' }, [say.may[s.mode], s.mode !== 'discovery' && (s.risk === 'medium' ? say.riskyMore : say.risky), say.longest(spoken(s.longest)), s.web ? say.webYes : say.webNo, s.self ? say.selfYes : say.selfNo].filter(Boolean).map((x) => h('li', {}, x))), h('div', { class: 'gap' }, paste(say.change1, s.mode === 'discovery' ? say.lockedSay : say.changeSay))),
    block(say.never, h('ul', { class: 'lines' }, say.neverList.map((x) => h('li', {}, x)))),
    block(say.setup, bad.length ? [h('p', {}, say.setupBad), h('ul', { class: 'lines' }, bad.map((x) => h('li', {}, x.what, x.fix && h('p', { class: 'quiet' }, x.fix))))] : h('p', {}, say.setupGood)),
    block(say.advanced, h('p', { class: 'quiet' }, say.advancedLead), h('ul', { class: 'doors' }, Object.entries(DETAILS).map(([k, [name]]) => h('li', {}, link(`settings/${k}`, name in words() ? words()[name] : name))))),
  ]
}
let translated = {}
const words = () => (language.now === 'tr' ? translated : {})
import('/words.js').then((m) => { translated = m.DETAIL })
const DRAW = { home, discoveries, history, learning, settings }

/* ---------- Moving around ---------- */

function shell() {
  document.documentElement.lang = language.now
  $('skip').textContent = say.skip
  $('project').setAttribute('aria-label', say.project)
  $('language').textContent = language.now === 'tr' ? 'English' : 'Türkçe'
  $('language').setAttribute('lang', language.now === 'tr' ? 'en' : 'tr')
  $('nav').setAttribute('aria-label', say.project)
  $('nav').replaceChildren(...(at.project ? Object.keys(PAGES).map((id) => h('a', { href: `#${at.project}/${id}`, 'aria-current': id === at.page ? 'page' : null }, say[id])) : []))
}
const drawing = () => (at.detail ? [h('p', {}, link('settings', `‹ ${say.back}`)), DETAILS[at.detail][2](at.data)] : DRAW[at.page](at.data))
/** A new drawing keeps what is unfolded, where the reader is, and the field they are in. */
function draw(fresh) {
  const open = new Set([...document.querySelectorAll('details[open]')].map((x) => x.dataset.id))
  const [active, from, y] = [document.activeElement?.dataset?.id, document.activeElement?.selectionStart, scrollY]
  $('content').className = at.detail ? 'wide' : ''
  $('content').replaceChildren(...[drawing()].flat(9).filter(Boolean))
  document.title = `${at.detail ? words()[DETAILS[at.detail][0]] ?? DETAILS[at.detail][0] : say[at.page]} · ${$('project').selectedOptions[0]?.textContent ?? ''}`
  if (fresh) { scrollTo(0, 0); return }
  // Opening one can bring others inside of it.
  for (let i = 0; i < 2; i++) for (const x of document.querySelectorAll('details:not([open])')) if (open.has(x.dataset.id)) { x.open = true; x.fill?.() }
  scrollTo(0, y)
  const el = active && document.querySelector(`[data-id="${CSS.escape(active)}"]`)
  if (el) { el.focus({ preventScroll: true }); try { if (from !== null && from !== undefined) el.setSelectionRange(from, from) } catch { /* not a text field */ } }
}
let turn = 0
/** quiet: only when something changed. same: with the data that is there, after a choice on the page itself. */
door.reload = async (quiet = false, same = false) => {
  if (same) return draw(false)
  const mine = ++turn
  const part = at.detail ? DETAILS[at.detail][1] : PAGES[at.page]
  const before = had(part)
  // What was read a moment ago stands there at once, and is replaced when the new answer differs.
  if (!quiet && before) { at.data = before; at.drawn = JSON.stringify(before); draw(true); quiet = true }
  if (!quiet) $('content').replaceChildren(h('p', { class: 'loading', role: 'status' }, say.loading))
  try {
    const { data } = await get(part)
    if (mine !== turn) return
    $('live').textContent = ''
    const text = JSON.stringify(data)
    // Somebody who writes an answer is not interrupted.
    if (quiet && (text === at.drawn || document.activeElement?.closest?.('.reason'))) return
    at.data = data
    at.drawn = text
    draw(!quiet)
  } catch (error) {
    if (mine !== turn) return
    if (error.status === 401) return closed()
    if (quiet) { $('live').textContent = say.stale; return }
    $('content').replaceChildren(...title(say.error, error.message).filter(Boolean), paste(say.errorSay, 'node .ai-kit/kit.mjs'))
  }
}
function closed() {
  sessionStorage.removeItem('kit-key')
  door.key = null
  at.project = null
  shell()
  $('live').textContent = ''
  $('content').replaceChildren(h('h1', {}, say.closedTitle), paste(say.closed, '/dashboard'))
}
function follow() {
  if (location.hash.includes('.')) return
  const [project, page, detail] = location.hash.slice(1).split('/')
  const list = [...$('project').options].map((x) => x.value)
  at.project = list.includes(project) ? project : list.at(-1)
  at.page = Object.hasOwn(PAGES, page ?? '') ? page : 'home'
  at.detail = at.page === 'settings' && Object.hasOwn(DETAILS, detail ?? '') ? detail : null
  at.stamp = ''
  $('project').value = at.project
  shell()
  door.reload()
}
async function start() {
  shell()
  // A new opening in a tab that is still there comes with a new ticket.
  addEventListener('hashchange', () => { if (location.hash.includes('.')) location.reload() })
  $('language').addEventListener('click', () => { speak(language.now === 'tr' ? 'en' : 'tr'); shell(); if (at.data && at.project) draw(false); else if (!door.key) closed() })
  const [first, ticket] = location.hash.slice(1).split('.')
  door.key = sessionStorage.getItem('kit-key')
  if (ticket) {
    history_(`#${first}/home`)
    try { door.key = (await api('/api/enter', { ticket })).key; sessionStorage.setItem('kit-key', door.key) } catch { if (!door.key) return closed() }
  }
  if (!door.key) return closed()
  let list
  try { list = await api('/api/projects') } catch { return closed() }
  if (!list.length) return closed()
  $('project').replaceChildren(...list.map((p) => h('option', { value: p.id }, p.name)))
  $('project').disabled = list.length === 1
  addEventListener('hashchange', follow)
  $('project').addEventListener('change', (e) => { Object.assign(wish, { sent: false, agreed: false }); location.hash = `${e.target.value}/${at.page}` })
  follow()
  // The records are looked at every few seconds, and read again only when one of them changed. A clock runs on in a session.
  let beat = 0
  setInterval(async () => {
    if (document.hidden || !door.key) return
    try {
      const { stamp } = await api(of('/api/stamp'))
      const changed = at.stamp && stamp !== at.stamp
      at.stamp = stamp
      if (changed || (++beat % 6 === 0 && at.data?.run)) await door.reload(true)
    } catch (error) { if (error.status === 401) closed(); else $('live').textContent = say.stale }
  }, 5000)
}
const history_ = (hash) => window.history.replaceState(null, '', hash)
start()
