#!/usr/bin/env node
// What people really see: measured in the running page, kept with its picture, and compared before and after.
// A page of this machine is opened in an installed browser. One that needs a sign-in, or lies elsewhere, is measured in
// the browser you have: any that can run a line of JavaScript and take a picture. Numbers find what is broken. What is
// good, somebody has to see.
//   node .ai-kit/interface.mjs                    what was looked at for this work, and what is missing
//   node .ai-kit/interface.mjs identity           colours, fonts and sizes this project has: what a change keeps
//   node .ai-kit/interface.mjs look <http://localhost:3000/ | file:///...> --view <name> [--widths 375,1280] [--state empty] [--when before|after] [--dark]
//   node .ai-kit/interface.mjs measure            the JavaScript to run in the page; it returns JSON and changes nothing
//   node .ai-kit/interface.mjs enter <file|-> --view <name> [--state empty] [--shot <picture>] [--when before|after]
//   node .ai-kit/interface.mjs compare            what is repaired, what is new, what stayed
//   node .ai-kit/interface.mjs blind <view>       words for a reader who does not know which picture is the new one
//   node .ai-kit/interface.mjs judged <file>      their answer
//   node .ai-kit/interface.mjs unseen --why "..." it could not be looked at; the reason is reported
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { browser, foreign, visit } from './browser.mjs'
import { tree } from './docs.mjs'
import { keepEvidence } from './evaluate.mjs'
import { redact } from './integrity.mjs'
import { ROOT, config, isMain, isPrivate, isTest, matches, snapshot } from './lib.mjs'
import { FACE, cli, currentBranch, learningDir, load, locked, options, save, shortId, slug } from './state.mjs'

const KINDS = {
  sideways: ['serious', 'the page is wider than the window, so it moves sideways'],
  covered: ['serious', 'a control lies under something else and cannot be clicked'],
  nameless: ['serious', 'a control without a name: a screen reader says only "button"'],
  unlabelled: ['serious', 'a field that does not say what belongs into it'],
  contrast: ['serious', 'text that is hard to read against its background'],
  picture: ['', 'a picture without a text for those who do not see it'],
  small: ['', 'a control smaller than 24 by 24 pixels'],
  tiny: ['', 'text below 12 pixels'],
  cut: ['', 'text that is cut off'],
  wide: ['', 'lines of more than 100 characters'],
  headings: ['', 'headings that do not follow each other'],
  page: ['', 'the page itself lacks something'],
}

/**
 * Runs inside the page and nowhere else, so it uses nothing from this file. Reads, and changes nothing. No text of
 * fields, no address beyond the path: what people typed does not belong into a record.
 */
/* c8 ignore start */
function inPage() {
  const problems = []
  const wide = document.documentElement.clientWidth
  const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 }
  const at = (e) => { const own = (x) => x.id && !/\d{3,}|:/.test(x.id) ? `#${x.id}` : `${x.localName}${[...x.classList].filter((c) => /^[a-z][\w-]*$/i.test(c)).slice(0, 2).map((c) => `.${c}`).join('')}`; const up = e.parentElement?.closest('[id],main,nav,header,footer,section,form,dialog'); return `${up && up !== document.body ? `${own(up)} ` : ''}${own(e)}` }
  const add = (kind, e, what = '') => { if (problems.length < 200) problems.push({ kind, at: typeof e === 'string' ? e : at(e), what: String(what).replace(/\s+/g, ' ').trim().slice(0, 80) }) }
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
  const pen = canvas.getContext('2d', { willReadFrequently: true })
  const known = {}
  const rgba = (c) => known[c] ??= (() => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] })()
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const light = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  // Behind a picture or a gradient nobody can tell from the styles; that is counted and not guessed.
  const behind = (e) => { const layers = []; for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.backgroundImage !== 'none') return null; const c = rgba(s.backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 0.999) break } return layers.reverse().reduce((b, c) => over(c, b), [255, 255, 255, 1]) }
  const all = [...document.body.querySelectorAll('*')].filter((e) => !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(e.tagName) && !e.closest('svg') && seen(e)).slice(0, 6000)
  const count = (map, k) => { map[k] = (map[k] ?? 0) + 1 }
  const style = { fonts: {}, sizes: {}, weights: {}, colours: {}, corners: {}, gaps: {} }
  let unsure = 0
  let words = 0
  for (const e of all) {
    const s = getComputedStyle(e)
    for (const k of ['rowGap', 'paddingTop', 'paddingLeft', 'marginTop', 'marginBottom']) if (parseFloat(s[k]) > 0) count(style.gaps, `${Math.round(parseFloat(s[k]))}`)
    if (parseFloat(s.borderTopLeftRadius) > 0) count(style.corners, s.borderTopLeftRadius)
    const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim()
    if (!text) continue
    words += text.split(/\s+/).length
    const size = parseFloat(s.fontSize)
    count(style.fonts, s.fontFamily.split(',')[0].replace(/["']/g, '').trim()); count(style.sizes, `${Math.round(size * 10) / 10}`); count(style.weights, s.fontWeight); count(style.colours, s.color)
    const hidden = e.closest('[aria-hidden=true]')
    if (size < 12) add('tiny', e, `${size}px "${text.slice(0, 40)}"`)
    const back = behind(e)
    if (!back) unsure++
    else if (!hidden && !e.closest('[disabled],[aria-disabled=true]')) { const front = over(rgba(s.color), back); const [a, b] = [light(front), light(back)].sort((x, y) => y - x); const ratio = (a + 0.05) / (b + 0.05); const need = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5; if (ratio < need - 0.05) add('contrast', e, `${ratio.toFixed(1)} instead of ${need}: "${text.slice(0, 40)}"`) }
    if (['hidden', 'clip'].includes(s.overflowX) && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 4 && !e.title) add('cut', e, `"${text.slice(0, 40)}"`)
    if (text.length > 200 && s.display !== 'inline' && e.getBoundingClientRect().width / (size * 0.5) > 100) add('wide', e)
  }
  if (document.documentElement.scrollWidth > wide + 1) {
    const out = all.filter((e) => e.getBoundingClientRect().right > wide + 1 && !(function inside(x) { for (let p = x.parentElement; p && p !== document.body; p = p.parentElement) if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(p).overflowX)) return true; return false })(e))
    const last = out.filter((e) => !out.some((x) => x !== e && e.contains(x)))
    for (const e of last.slice(0, 5)) add('sideways', e, `${Math.round(e.getBoundingClientRect().right - wide)}px too far`)
    if (!last.length) add('sideways', 'page', `${document.documentElement.scrollWidth}px in ${wide}px`)
  }
  const said = (e) => { const by = (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((i) => document.getElementById(i)?.textContent ?? '').join(' '); return [e.getAttribute('aria-label'), by, e.innerText, e.title, e.value && ['submit', 'button', 'reset'].includes(e.type) ? e.value : '', ...[...e.querySelectorAll('img[alt],svg title,[aria-label]')].map((x) => x.alt ?? x.getAttribute('aria-label') ?? x.textContent)].some((t) => t?.trim()) }
  const controls = all.filter((e) => e.matches('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[tabindex]:not([tabindex="-1"])'))
  for (const e of controls) {
    const r = e.getBoundingClientRect()
    if (e.matches('input:not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),select,textarea')) { if (!e.labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title) add('unlabelled', e) } else if (e.matches('a,button,input,[role=button],[role=link],[role=tab]') && !said(e) && !(e.matches('input[type=image]') && e.alt)) add('nameless', e)
    const inText = e.localName === 'a' && getComputedStyle(e).display === 'inline'
    if (!inText && (r.width < 24 || r.height < 24) && !e.labels?.length) add('small', e, `${Math.round(r.width)} by ${Math.round(r.height)}`)
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
    if (x > 0 && y > 0 && x < wide && y < innerHeight) { const top = document.elementFromPoint(x, y); if (top && top !== e && !e.contains(top) && !top.contains(e) && !(e.labels && [...e.labels].some((l) => l.contains(top)))) add('covered', e, `by ${at(top)}`) }
  }
  for (const e of document.body.querySelectorAll('img:not([alt])')) if (seen(e)) add('picture', e)
  const heads = all.filter((e) => /^H[1-6]$/.test(e.tagName))
  if (!heads.some((e) => e.tagName === 'H1')) add('headings', 'page', 'no first heading')
  heads.forEach((e, i) => { const [a, b] = [Number(e.tagName[1]), Number(heads[i - 1]?.tagName[1] ?? 0)]; if (b && a > b + 1) add('headings', e, `h${a} after h${b}`) })
  if (!document.documentElement.lang) add('page', 'html', 'no language: a screen reader reads it with the wrong voice')
  if (!document.title.trim()) add('page', 'title', 'no title')
  if (!document.querySelector('meta[name=viewport]')) add('page', 'viewport', 'no viewport: phones show it small')
  return { version: 1, path: location.pathname, width: wide, height: innerHeight, problems, style, counts: { controls: controls.length, words, headings: heads.length, unsure, long: Math.round(document.documentElement.scrollHeight / innerHeight * 10) / 10 } }
}
/* c8 ignore stop */
export const measureText = `JSON.stringify((${inPage.toString()})())`

const FORM = '{"by": "who looked, not the author", "better": "A | B | same", "because": "what somebody using it would notice", "findings": [{"at": "where", "what": "what is wrong", "serious": true}]}'
const text = (v) => typeof v === 'string' && v.trim().length > 0
const short = (t, n) => redact(String(t ?? '')).replace(/\s+/g, ' ').trim().slice(0, n)
/** Refuses what the measuring script did not write, and keeps nothing it does not know. */
export function reading(d) {
  if (typeof d === 'string') d = JSON.parse(d)
  if (d?.version !== 1 || !Array.isArray(d.problems) || !(d.width >= 200) || typeof d.style !== 'object' || typeof d.counts !== 'object') throw new Error('this is not what "measure" returns')
  const numbers = (o, n = 40) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => Number.isFinite(v) && k.length < 60).sort((a, b) => b[1] - a[1]).slice(0, n))
  return {
    path: short(d.path, 120), width: Math.round(d.width), height: Math.round(d.height) || 0,
    problems: d.problems.filter((p) => KINDS[p?.kind]).slice(0, 200).map((p) => ({ kind: p.kind, at: short(p.at, 120), what: short(p.what, 100) })),
    style: Object.fromEntries(['fonts', 'sizes', 'weights', 'colours', 'corners', 'gaps'].map((k) => [k, numbers(d.style[k])])), counts: numbers(d.counts),
  }
}
const keyOf = (v) => `${v.view}@${v.width}${v.state ? `:${v.state}` : ''}`
const all = (cwd) => ({ latest: {}, work: {}, ...load('views', {}, cwd) })
const mine = (cwd) => all(cwd).work[currentBranch(cwd)] ?? {}
const contentOf = (cwd) => snapshot({ cwd }).id ?? 'none'
const serious = (list) => list.filter((p) => KINDS[p.kind][0])
/** One line per kind and place; the number in it may change without it being another problem. */
export function difference(before, after) {
  const key = (p) => `${p.kind}\0${p.at}`
  const bag = (list) => { const n = {}; for (const p of list) (n[key(p)] ??= []).push(p); return n }
  const [a, b] = [bag(before.problems), bag(after.problems)]
  const more = (x, y) => Object.entries(x).flatMap(([k, list]) => list.slice((y[k] ?? []).length))
  const kinds = (v, k) => Object.keys(v.style[k] ?? {}).length
  return {
    repaired: more(a, b), added: more(b, a), stayed: before.problems.length - more(a, b).length,
    style: Object.fromEntries(['fonts', 'sizes', 'colours', 'corners', 'gaps'].map((k) => [k, [kinds(before, k), kinds(after, k)]])),
    counts: Object.fromEntries(['controls', 'words', 'long'].map((k) => [k, [before.counts[k] ?? 0, after.counts[k] ?? 0]])),
    fonts: Object.keys(after.style.fonts).filter((f) => !before.style.fonts[f]),
  }
}
const say = (p) => `${KINDS[p.kind][1]}: ${p.at}${p.what ? ` (${p.what})` : ''}`
const grouped = (list, n = 3) => Object.keys(KINDS).flatMap((k) => { const same = list.filter((p) => p.kind === k); return same.length ? [`${KINDS[k][0] ? 'SERIOUS ' : ''}${KINDS[k][1]}: ${same.slice(0, n).map((p) => `${p.at}${p.what ? ` (${p.what})` : ''}`).join('; ')}${same.length > n ? ` and ${same.length - n} more` : ''}`] : [] })
const move = ([a, b]) => (a === b ? `${a}` : `${a} -> ${b}`)

/** What is looked at for exactly this content: {says, open: what is still missing}. */
export function looked(cwd = ROOT) {
  const now = contentOf(cwd)
  const list = Object.values(mine(cwd))
  const done = list.filter((v) => v.after?.content === now)
  const unseen = load('unseen', {}, cwd)[now]
  return { done, unseen, list }
}
/** Why work on the face of the product is not finished. Empty when it was seen, or somebody said why it was not. */
export function unlooked(files, cwd = ROOT) {
  const face = files.filter((f) => FACE.test(f) && !isTest(f) && !/^(\.ai-kit|\.claude)\//.test(f))
  if (!face.length) return []
  const { done, unseen } = looked(cwd)
  if (done.length || unseen) return []
  return [`nobody looked at the running interface with this content (${face.slice(0, 3).join(', ')}): node .ai-kit/interface.mjs look <address> --view <name>; if it cannot be run: interface.mjs unseen --why "..."`]
}
function evidenceText(cwd) {
  const { done, unseen, list } = looked(cwd)
  if (!done.length) return unseen ? { says: `not looked at: ${unseen}` } : null
  const sum = (w, all) => all.reduce((n, v) => n + (v[w]?.problems.length ?? 0), 0)
  const both = done.filter((v) => v.before)
  const judged = done.map((v) => v.judged).filter((j) => j?.content === contentOf(cwd))
  return { says: `${done.map(keyOf).join(', ')}: ${both.length ? `${sum('before', both)} problems before, ${sum('after', both)} now` : `${sum('after', done)} problems`}${judged.length ? `; ${judged.map((j) => `${j.by} found the ${j.better === 'same' ? 'two equal' : `${j.better} better`}`).join(', ')}` : '; nobody judged how it looks'}${list.length > done.length ? `; ${list.length - done.length} view(s) not looked at again since the last change` : ''}`, trust: 'measured in the page; what a script cannot see is not in it' }
}

/** What the project looks like by its own words: variables, theme and fonts, most used first. */
export function identity(repo, c = config()) {
  const files = repo.paths.filter((p) => (FACE.test(p) || /(^|\/)(tailwind\.config|theme|tokens)[\w.-]*\.(js|ts|mjs|cjs|json)$/.test(p)) && !isTest(p, c) && !isPrivate(p, c) && !matches(p, c.hygiene.ignore) && !/(^|\/)(node_modules|vendor|dist|build|\.ai-kit|\.claude)\/|\.min\./.test(p))
  const names = {}; const colours = {}; const fonts = {}; const sizes = {}; const corners = {}
  const count = (m, k, p) => { (m[k] ??= { n: 0, at: p }).n++ }
  for (const p of files) {
    const t = repo.text(p)
    if (t.length > 400_000) continue
    for (const m of t.matchAll(/(--[\w-]+)\s*:\s*([^;}\n]{1,80})/g)) names[m[1]] ??= { value: m[2].trim(), at: p }
    for (const m of t.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|\b(?:rgb|hsl|oklch)a?\([^)]{3,40}\)/gi)) count(colours, m[0].toLowerCase(), p)
    for (const m of t.matchAll(/font-family\s*:\s*([^;}\n]{2,80})/g)) count(fonts, m[1].split(',')[0].replace(/["']/g, '').trim(), p)
    for (const m of t.matchAll(/font-size\s*:\s*([\d.]+(?:px|rem|em))/g)) count(sizes, m[1], p)
    for (const m of t.matchAll(/border-radius\s*:\s*([^;}\n]{1,30})/g)) count(corners, m[1].trim(), p)
  }
  const best = (m, n) => Object.entries(m).sort((a, b) => b[1].n - a[1].n).slice(0, n).map(([k, v]) => ({ value: k, times: v.n, at: v.at }))
  const loose = Object.keys(colours).filter((k) => !Object.values(names).some((v) => v.value.toLowerCase() === k))
  return { files: files.length, variables: Object.entries(names).slice(0, 40).map(([name, v]) => ({ name, ...v })), colours: best(colours, 12), fonts: best(fonts, 6), sizes: best(sizes, 12), corners: best(corners, 6), all: { colours: Object.keys(colours).length, sizes: Object.keys(sizes).length, corners: Object.keys(corners).length }, loose: loose.length }
}
function identityText(d) {
  if (!d.files) return 'no file here decides what somebody sees'
  const row = (name, list) => (list.length ? `${name}: ${list.map((x) => `${x.value} (${x.times})`).join(', ')}` : '')
  return [d.variables.length ? `named values: ${d.variables.slice(0, 24).map((v) => `${v.name}: ${v.value}`).join('; ')}\n  defined in ${[...new Set(d.variables.map((v) => v.at))].slice(0, 4).join(', ')}` : 'no named values: colours and sizes are written where they are used',
    row('colours', d.colours), row('fonts', d.fonts), row('sizes of text', d.sizes), row('corners', d.corners),
    d.loose > 8 && d.variables.length ? `${d.loose} of ${d.all.colours} colours stand outside of the named values: a change that uses the names makes it more of one piece` : '',
    'This is what a change keeps, unless the owner wants another look. Utility classes and themes built at run time are not in it: look at the page too.'].filter(Boolean).join('\n')
}

export function main(argv, cwd = ROOT, c = config()) {
  const [command, ...rest] = argv
  const o = options(rest, { flags: ['dark'] })
  if (command === 'measure') return measureText
  if (command === 'identity') return identityText(identity(tree(cwd), c))
  const branch = currentBranch(cwd)
  const change = (work) => locked('views', cwd, () => { const s = all(cwd); const r = work(s, s.work[branch] ??= {}); save('views', s, cwd); return r })
  const note = () => { const e = evidenceText(cwd); if (e) keepEvidence('seen', e, cwd) }
  const json = () => JSON.parse(readFileSync(!o._[0] || o._[0] === '-' ? 0 : resolve(cwd, o._[0]), 'utf8'))
  if (!command) {
    const { done, unseen, list } = looked(cwd)
    return [...list.map((v) => `${keyOf(v)}: ${v.before ? `before, ${v.before.problems.length} problems` : 'NOT SEEN BEFORE the change'}; ${v.after ? `after, ${v.after.problems.length}${done.includes(v) ? '' : ', but the code changed since'}` : 'not seen after it'}${v.judged ? `; judged by ${v.judged.by}` : ''}`), unseen ? `not looked at: ${unseen}` : '',
      list.length ? '' : 'nothing was looked at on this branch. Before the first change: look <address> --view <name>'].filter(Boolean).join('\n')
  }
  if (['enter', 'look'].includes(command)) {
    if (!text(o.view)) throw new Error('--view: a name for what is shown, such as home or checkout')
    if (o.when !== undefined && !['before', 'after'].includes(o.when)) throw new Error('--when is before or after')
  }
  if (command === 'look') {
    const no = foreign(o._[0] ?? '', cwd)
    if (no) throw new Error(no)
    const path = browser(c.interface.browser)
    if (!path) throw new Error('no Chrome, Chromium or Edge was found. Name one in "interface.browser", or use the browser you have: "measure", then "enter"')
    const widths = o.widths ? o.widths.split(',').map(Number) : c.interface.widths
    if (!widths.length || widths.length > 6 || widths.some((w) => !(Number.isInteger(w) && w >= 200 && w <= 4000))) throw new Error('--widths: up to six, from 200 to 4000')
    const before = contentOf(cwd)
    return visit(o._[0], widths.map((width) => ({ width, height: width < 600 ? 812 : 800 })), measureText, { path, root: cwd, dark: o.dark }).then((seen) => { if (contentOf(cwd) !== before) throw new Error('the code changed while the page was open, so nobody knows which one was seen: look again'); return seen }).then((seen) => seen.map(({ width, value, picture, broken }) => {
      const dir = join(learningDir(cwd), 'pictures')
      mkdirSync(dir, { recursive: true })
      const full = `${branch}-${o.view}-${width}${o.state ? `-${o.state}` : ''}${o.dark ? '-dark' : ''}`
      const named = `${slug(full)}-${shortId(full)}`
      const now = join(dir, `${named}-new.png`)
      writeFileSync(now, picture)
      const { text, when } = enter({ ...reading(value), width }, { ...o, ...(o.dark ? { state: [o.state, 'dark'].filter(Boolean).join(' ') } : {}), shot: now }, `${named}-`)
      return `${text}\n  picture: ${join(dir, `${named}-${when}.png`)}${broken ? `\n  THE PAGE REPORTS AN ERROR: ${short(broken, 200)}` : ''}`
    }).join('\n'))
  }
  if (command === 'enter') return enter(reading(json()), o).text
  function enter(d, o, keepAs = null) {
    let shot = null
    if (o.shot) {
      const path = resolve(cwd, o.shot)
      if (!existsSync(path) || !['.png', '.jpg', '.jpeg', '.webp'].includes(extname(path).toLowerCase())) throw new Error('--shot: a picture that exists')
      shot = { path, hash: createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) }
    }
    const v = { view: short(o.view, 40), width: d.width, ...(o.state ? { state: short(o.state, 40) } : {}) }
    const entry = { ...d, ...(shot ? { shot } : {}), at: new Date().toISOString(), content: contentOf(cwd) }
    const kept = change((s, w) => {
      const x = w[keyOf(v)] ??= v
      const when = o.when ?? (x.before ? 'after' : 'before')
      if (when === 'after' && x.before?.content === entry.content) throw new Error('the code is the same as before the change, so this is no second look')
      if (keepAs) { const path = join(shot.path, '..', `${keepAs}${when}.png`); renameSync(shot.path, path); shot.path = path }
      x[when] = entry
      if (when === 'before') { delete x.after; delete x.judged }
      s.latest[keyOf(v)] = { ...v, problems: entry.problems, shot, at: entry.at }
      for (const old of Object.keys(s.latest).slice(0, -60)) delete s.latest[old]
      return { x, when }
    })
    note()
    const lines = grouped(d.problems)
    return { when: kept.when, text: [`${keyOf(v)}, ${kept.when}: ${d.problems.length} problem(s)${shot ? '' : '; no picture, so nobody can compare how it looks'}`, ...lines, d.counts.unsure ? `${d.counts.unsure} texts lie on a picture or gradient: look at their contrast yourself` : ''].filter(Boolean).join('\n') }
  }
  if (command === 'compare') {
    const both = Object.values(mine(cwd)).filter((v) => v.before && v.after)
    if (!both.length) return { text: 'nothing was seen both before and after', code: 1 }
    let bad = 0
    const out = both.map((v) => {
      const d = difference(v.before, v.after)
      bad += serious(d.added).length
      return [`${keyOf(v)}${v.after.content === contentOf(cwd) ? '' : '  THE CODE CHANGED SINCE: look again'}`, ...d.repaired.map((p) => `  repaired  ${say(p)}`).slice(0, 8), ...d.added.map((p) => `  NEW${KINDS[p.kind][0] ? ', SERIOUS' : ''}  ${say(p)}`).slice(0, 12), `  stayed: ${d.stayed}`,
        `  kinds of text sizes ${move(d.style.sizes)}, colours ${move(d.style.colours)}, corners ${move(d.style.corners)}, distances ${move(d.style.gaps)}; controls ${move(d.counts.controls)}, words ${move(d.counts.words)}, length in windows ${move(d.counts.long)}`,
        d.fonts.length ? `  a font that was not there before: ${d.fonts.join(', ')}. Meant?` : ''].filter(Boolean).join('\n')
    })
    return { text: `${out.join('\n')}\nFewer kinds of sizes and colours is more of one piece, not better by itself. Whether it is better to use: blind.`, code: bad ? 1 : 0 }
  }
  if (command === 'blind') {
    const v = Object.values(mine(cwd)).find((x) => [x.view, keyOf(x)].includes(o._[0]) && x.before?.shot && x.after?.shot)
    if (!v) throw new Error('a view with a picture before and after: enter both with --shot')
    // Whoever knows which one is new finds it better.
    const first = parseInt(shortId(`${v.before.shot.hash}${v.after.shot.hash}`), 16) % 2 ? 'before' : 'after'
    const other = first === 'before' ? 'after' : 'before'
    for (const w of [first, other]) if (!existsSync(v[w].shot.path)) throw new Error(`the picture is gone: ${v[w].shot.path}`)
    return `Two pictures of the same part of a product (${v.view}, ${v.width} pixels wide). You made neither. Look at both as somebody who came to get something done: what does the eye meet first, is that what matters, what would you do next, what is in the way?\nA: ${v[first].shot.path}\nB: ${v[other].shot.path}\nSame is a possible answer. Answer only with JSON: ${FORM}`
  }
  if (command === 'judged') {
    const d = json()
    const view = o.view ?? d.view
    if (!text(d.by) || /^(me|self|author|the author)$/i.test(d.by.trim()) || !['A', 'B', 'same'].includes(d.better) || !text(d.because) || !Array.isArray(d.findings)) throw new Error(`${FORM}\nWhoever made it does not judge it`)
    const said = change((s, w) => {
      const v = Object.values(w).find((x) => (!view || [x.view, keyOf(x)].includes(view)) && x.before?.shot && x.after?.shot)
      if (!v) throw new Error('--view: one with both pictures')
      const first = parseInt(shortId(`${v.before.shot.hash}${v.after.shot.hash}`), 16) % 2 ? 'before' : 'after'
      const better = d.better === 'same' ? 'same' : (d.better === 'A') === (first === 'after') ? 'new' : 'old'
      v.judged = { by: short(d.by, 60), better, because: short(d.because, 300), findings: d.findings.slice(0, 8).map((f) => ({ at: short(f?.at, 100), what: short(f?.what, 200), serious: f?.serious === true })), content: v.after.content }
      return v.judged
    })
    note()
    return { text: `${said.better === 'new' ? 'the new one is better' : said.better === 'old' ? 'THE OLD ONE IS BETTER: refine it, or take it back' : 'no difference that somebody would notice: is it worth keeping?'}. ${said.because}\n${said.findings.map((f) => `- ${f.serious ? 'serious, ' : ''}${f.at}: ${f.what}`).join('\n')}`.trim(), code: said.better === 'old' ? 1 : 0 }
  }
  if (command === 'unseen') {
    if (!text(o.why)) throw new Error('--why: why it cannot be run or looked at')
    save('unseen', Object.fromEntries([...Object.entries(load('unseen', {}, cwd)), [contentOf(cwd), short(o.why, 200)]].slice(-20)), cwd)
    note()
    return 'kept. Say in the report that nobody saw it.'
  }
  throw new Error('commands: (none), identity, look, measure, enter, compare, blind, judged, unseen')
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
