// The few pictures of the page. Each has its numbers as a table beside it, a tip for pointer and keyboard, and no
// colour that says something alone.
const SVG = 'http://www.w3.org/2000/svg'
export function h(tag, props = {}, ...inside) {
  const el = document.createElement(tag)
  set(el, props)
  el.append(...inside.flat(9).filter((x) => x !== null && x !== undefined && x !== false).map((x) => (x instanceof Node ? x : String(x))))
  return el
}
function set(el, props) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'at') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x)
    else if (k === 'tip') hint(el, v)
    else if (k === 'value') el.value = v
    else el.setAttribute(k, v === true ? '' : v)
  }
}
const s = (tag, props, ...inside) => { const el = document.createElementNS(SVG, tag); set(el, props); el.append(...inside.flat(9).filter((x) => x !== null && x !== undefined && x !== false && x !== '').map((x) => (x instanceof Node ? x : document.createTextNode(String(x))))); return el }
function hint(el, text) {
  const tip = document.getElementById('tip')
  const show = (x, y) => { tip.textContent = text; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, x + 12))}px`; tip.style.top = `${y - r.height - 12 < 8 ? y + 18 : y - r.height - 12}px` }
  el.setAttribute('aria-label', text.replace(/\n/g, ', '))
  el.setAttribute('tabindex', '0')
  el.addEventListener('pointermove', (e) => show(e.clientX, e.clientY))
  el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); show(r.x + r.width / 2, r.y) })
  for (const e of ['pointerleave', 'blur']) el.addEventListener(e, () => { tip.hidden = true })
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') tip.hidden = true })
}
export const span = (n) => (n === null || n === undefined ? '–' : n >= 90 ? `${Math.floor(n / 60)} h${Math.round(n % 60) ? ` ${Math.round(n % 60)} min` : ''}` : `${Math.round(n)} min`)

/** The hours of one session: what they went into, where it is now, and the share of the closing. */
export function rail(run) {
  const { max, active, reserve } = run.time
  const share = (n) => `${Math.min(100, Math.max(0, 100 * n / max))}%`
  let at = 0
  const pieces = run.tasks.map((t) => {
    const minutes = Math.max(0.5, t.minutes ?? 0)
    const el = h('button', { class: `piece ${['blocked', 'rejected'].includes(t.state) ? 'failed' : t.state === 'open' ? 'open' : ''}`, at: { left: share(at), width: `calc(${share(minutes)} - 2px)` }, tip: `${t.title}\n${t.state === 'done' ? 'kept' : t.state === 'open' ? 'in work' : 'put aside'}, ${span(t.minutes)}${t.expected ? ` of about ${span(t.expected)} expected` : ''}` })
    at += minutes
    return el
  })
  return h('div', { class: 'rail', role: 'group', 'aria-label': `${span(active)} of ${span(max)} worked` },
    h('div', { class: 'track' }, pieces, h('div', { class: 'reserve', at: { width: share(reserve) } }), h('div', { class: 'now', at: { left: share(active) } })),
    h('div', { class: 'scale' }, h('span', {}, 'start'), h('span', {}, `${span(active)} worked, ${span(Math.max(0, max - active))} left`), h('span', {}, `${span(max)}; the last ${span(reserve)} are for closing`)),
    h('div', { class: 'legend' }, h('span', { class: 'a' }, 'kept'), h('span', { class: 'c' }, 'in work'), h('span', { class: 'b' }, 'put aside')))
}
const nice = (max) => { const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((x) => max / x <= 5) ?? Math.ceil(max / 5); return { step, top: Math.max(step, Math.ceil(max / step) * step) } }
/** Finished tasks per week: at the first try, later, given up. */
export function weekly(weeks) {
  const [W, H, L, B] = [860, 220, 34, 26]
  const { step, top } = nice(Math.max(...weeks.map((w) => w.done + w.blocked)))
  const y = (n) => 10 + (H - B - 10) * (1 - n / top)
  const band = (W - L) / Math.max(6, weeks.length)
  const bar = Math.min(24, band * 0.6)
  const day = (d) => new Date(`${d}T00:00Z`).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return h('div', {}, s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Finished tasks per week' },
    Array.from({ length: Math.round(top / step) + 1 }, (_, i) => [s('line', { class: i ? 'grid' : 'base', x1: L, x2: W, y1: y(i * step), y2: y(i * step) }), s('text', { x: L - 8, y: y(i * step) + 4, 'text-anchor': 'end' }, i * step)]),
    weeks.flatMap((w, i) => {
      const x = L + band * i + (band - bar) / 2
      const parts = [['a', w.first], ['c', w.done - w.first], ['b', w.blocked]].filter(([, n]) => n > 0)
      let from = 0
      return [...parts.map(([c, n], k) => { const [y1, y2] = [y(from + n), y(from)]; from += n; const r = k === parts.length - 1 ? 4 : 0; const t = y1 + (k === parts.length - 1 ? 0 : 2); return s('path', { class: c, d: `M${x} ${y2}V${t + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${y2}z` }) }),
        s('text', { x: x + bar / 2, y: H - 6, 'text-anchor': 'middle' }, i % Math.ceil(weeks.length / 8) ? '' : day(w.from)),
        s('rect', { class: 'hit', x: L + band * i, y: 0, width: band, height: H - B, tip: `Week of ${day(w.from)}\nfirst try: ${w.first}\nlater try: ${w.done - w.first}\ngiven up: ${w.blocked}` })]
    })), h('div', { class: 'legend' }, h('span', { class: 'a' }, 'kept at the first try'), h('span', { class: 'c' }, 'kept later'), h('span', { class: 'b' }, 'given up')))
}
/** Expected against real minutes. On the line the guess was right; above it the task took longer. */
export function guesses(list) {
  const [W, H, L, B] = [860, 300, 44, 38]
  const { step, top } = nice(Math.max(...list.flatMap((t) => [t.expected, t.minutes])))
  const x = (n) => L + (W - L - 12) * n / top
  const y = (n) => 10 + (H - B - 10) * (1 - n / top)
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  return s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Expected and real minutes of each task' },
    ticks.map((n) => [s('line', { class: n ? 'grid' : 'base', x1: L, x2: W - 12, y1: y(n), y2: y(n) }), s('text', { x: L - 8, y: y(n) + 4, 'text-anchor': 'end' }, n), s('text', { x: x(n), y: H - 20, 'text-anchor': 'middle' }, n)]).flat(),
    s('line', { class: 'ref', x1: x(0), y1: y(0), x2: x(top), y2: y(top) }), s('text', { x: x(top) - 6, y: y(top) + 44, 'text-anchor': 'end' }, 'as expected'),
    s('text', { x: L, y: H - 2 }, 'expected minutes; upwards the real ones'),
    list.map((t) => s('circle', { class: 'a dot', cx: x(t.expected), cy: y(t.minutes), r: 6, tip: `${t.title}\nexpected ${t.expected} min, took ${t.minutes} min` })))
}
/** One whole in at most three parts. */
export function split(parts) {
  const all = parts.reduce((n, p) => n + p.value, 0)
  return h('div', {}, h('div', { class: 'split' }, parts.map((p, i) => p.value > 0 && h('button', { class: 'abc'[i], at: { flex: `${p.value} 1 0` }, tip: `${p.name}: ${p.text} (${Math.round(100 * p.value / all)}%)` }))),
    h('div', { class: 'legend' }, parts.map((p, i) => h('span', { class: 'abc'[i] }, `${p.name}, ${p.text}`))))
}
