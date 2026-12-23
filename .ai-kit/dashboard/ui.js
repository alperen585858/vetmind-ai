// Small pieces that both the simple and the detailed pages are made of, and the language they speak.
import { h } from '/charts.js'
import { DETAIL, LANGUAGES, WORDS } from '/words.js'

const kept = () => { try { return localStorage.getItem('kit-language') } catch { return null } }
export const language = { now: Object.hasOwn(LANGUAGES, kept() ?? '') ? kept() : navigator.language?.startsWith('tr') ? 'tr' : 'en' }
export function speak(to) { language.now = to; try { localStorage.setItem('kit-language', to) } catch { /* only for this visit */ } document.documentElement.lang = to }
/** The words of the simple pages. */
export const say = new Proxy({}, { get: (_, k) => WORDS[language.now][k] })
/** Fixed words of the detailed pages. */
const t = (x) => (typeof x === 'string' && language.now === 'tr' ? DETAIL[x] ?? x : x)

const day = (iso) => (iso ? new Date(iso).toLocaleDateString(language.now === 'tr' ? 'tr' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' }) : '–')
const clock = (iso) => (iso ? new Date(iso).toLocaleString(language.now === 'tr' ? 'tr' : 'en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–')
const number = (n) => (n === null || n === undefined ? t('not measured') : n >= 10_000 ? Intl.NumberFormat(language.now, { notation: 'compact', maximumFractionDigits: 1 }).format(n) : Intl.NumberFormat(language.now, { maximumFractionDigits: 2 }).format(n))
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`
const share = (n, all) => (all ? `${n} of ${all}` : t('not measured'))
const TONE = { good: '✓', warn: '!', bad: '✕', busy: '●', none: '○' }
const STATES = {
  done: ['good', 'kept'], open: ['none', 'open'], blocked: ['warn', 'given up'], rejected: ['bad', 'rejected'], skipped: ['none', 'left out'], dismissed: ['none', 'dismissed'], accepted: ['good', 'accepted'], cancelled: ['none', 'cancelled'], failed: ['bad', 'failed'],
  working: ['busy', 'working'], paused: ['warn', 'paused'], stopped: ['bad', 'stopped'], silent: ['warn', 'no sign for a while'], 'too old': ['warn', 'too old to go on'],
  'in use': ['good', 'in use'], ready: ['none', 'ready, not used yet'], limited: ['warn', 'switched off in part'], 'not installed': ['none', 'not installed'],
  active: ['good', 'in use'], experimental: ['busy', 'on trial'], candidate: ['none', 'candidate'], evaluated: ['good', 'tried, waits for a yes'], deprecated: ['none', 'replaced or retired'],
  improved: ['good', 'better'], better: ['good', 'better'], worse: ['bad', 'worse'], equivalent: ['none', 'the same'], same: ['none', 'the same'], unclear: ['none', 'not settled'], inconclusive: ['none', 'not settled'],
  APPROVE: ['good', 'approved'], REJECT: ['bad', 'refused'], PASS: ['good', 'passed'], FAIL: ['bad', 'failed'], passed: ['good', 'passed'], gone: ['none', 'dropped'],
}
function state(s, text) { const [tone, name] = STATES[s] ?? ['none', String(s)]; return h('span', { class: `state ${tone}` }, h('i', { 'aria-hidden': 'true' }, TONE[tone]), h('span', {}, text ?? t(name))) }
const mark = (tone, text) => h('span', { class: `state ${tone}` }, h('i', { 'aria-hidden': 'true' }, TONE[tone]), h('span', {}, t(text)))
const part = (title, note, ...inside) => h('section', {}, h('h2', {}, t(title)), note && h('p', { class: 'note' }, note), inside)
const head = (title, lead) => [h('h1', {}, t(title)), lead && h('p', { class: 'lead' }, lead)]
const facts = (list) => h('dl', { class: 'facts' }, list.filter(Boolean).map(([name, value, small, big]) => h('div', {}, h('dt', {}, t(name)), h('dd', { class: big ? 'big' : null }, value, small && h('small', {}, small)))))
const pairs = (list) => h('dl', { class: 'pairs' }, list.filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).flatMap(([k, v]) => [h('dt', {}, t(k)), h('dd', {}, Array.isArray(v) ? h('ul', {}, v.map((x) => h('li', {}, x))) : v)]))
const said = (list) => h('ul', { class: 'said' }, list.map((x) => h('li', {}, x)))
/** body: what is inside, or a function that makes it when somebody opens it. */
function fold(id, title, side, body) {
  if (typeof body !== 'function') return folded(id, title, side, body)
  const el = folded(id, title, side, [])
  el.fill = () => { if (!el.full) { el.full = true; el.lastChild.append(...[body()].flat(9).filter(Boolean)) } }
  el.addEventListener('toggle', () => { if (el.open) el.fill() })
  return el
}
const folded = (id, title, side, body) => h('details', { 'data-id': id }, h('summary', {}, h('span', { class: 'title' }, t(title)), h('span', { class: 'side' }, side)), h('div', { class: 'body' }, body))
const table = (heads, rows) => h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', { class: x[0] === '#' ? 'num' : null, scope: 'col' }, t(x.replace('#', '')))))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x, i) => h('td', { class: heads[i][0] === '#' ? 'num' : i === 0 ? 'wide' : null }, x ?? '–')))))))
function command(text) {
  const b = h('button', { type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = say.copied } catch { getSelection().selectAllChildren(b.previousSibling); b.textContent = say.selected }
    setTimeout(() => { b.textContent = say.copy }, 2000)
  } }, say.copy)
  return h('div', { class: 'command' }, h('code', {}, text), b)
}
const empty = (text, line) => h('div', { class: 'empty' }, h('p', {}, text), line && command(line))
/** A list with a search field and one choice, both of which survive a new drawing. */
const chosen = {}
function filtered(id, list, { by, pick, find, draw, none }) {
  const now = chosen[id] ??= { pick: '', find: '' }
  const holder = h('div', {})
  const fill = () => {
    const hits = list.filter((x) => (!now.pick || by(x) === now.pick) && (!now.find || find(x).toLowerCase().includes(now.find.toLowerCase())))
    holder.replaceChildren(...(hits.length ? hits.map(draw) : [h('p', { class: 'note' }, none ?? say.nothingFits)]))
    count.textContent = hits.length === list.length ? `${list.length}` : `${hits.length} of ${list.length}`
  }
  const count = h('span', { class: 'quiet', role: 'status' })
  const kinds = [...new Set(list.map(by).filter(Boolean))].sort()
  if (now.pick && !kinds.includes(now.pick)) now.pick = ''
  const bar = h('div', { class: 'filters' },
    h('input', { type: 'search', placeholder: say.search, 'aria-label': 'Search in this list', value: now.find, 'data-id': `${id}-find`, oninput: (e) => { now.find = e.target.value; fill() } }),
    h('select', { 'aria-label': pick, 'data-id': `${id}-pick`, value: now.pick, onchange: (e) => { now.pick = e.target.value; fill() } }, h('option', { value: '' }, pick), kinds.map((k) => h('option', { value: k, selected: k === now.pick }, k))), count)
  fill()
  return [bar, holder]
}
export const at = { project: null, page: 'home', detail: null, stamp: '', data: null, drawn: '' }
const go = (page, text) => h('a', { href: `#${at.project}/${page}` }, text)

export { command, clock, day, empty, facts, filtered, fold, go, head, mark, number, pairs, part, plural, said, share, state, STATES, table }
