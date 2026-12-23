// The time of a run: what "improve the interface for 3 hours" means, how long a task will probably take here,
// and what is left once the closing has its share. Used by limits.mjs and autopilot.mjs. It permits nothing:
// a wish is turned into options, and those are held against the owner's settings like any others.
import { median } from './compare.mjs'

const NUMBER = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10 }
/** Turkish is often typed without its own letters. Letter for letter, so that places in the text stay the same. */
const LETTERS = { ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' }
const folded = (text) => String(text ?? '').replace(/[ıİşŞğĞüÜöÖçÇ]/g, (x) => LETTERS[x]).toLowerCase()
const HOUR = '(?:hours?|hrs?|h|saat(?:ligine|lik)?)'
const MINUTE = '(?:minutes?|mins?|min|m|dakika(?:ligina|lik)?|dk)'
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, yirmi: 20, otuz: 30, kirk: 40, elli: 50, altmis: 60, doksan: 90 }
const COUNT = `(?:\\d+(?:[.,]\\d+)?|(?:(?:${[...Object.keys(TENS), 'on'].join('|')})[\\s-]+)?(?:${Object.keys(NUMBER).join('|')})|${Object.keys(TENS).join('|')})`
/** The part of an hour that is said without a number. */
const HALF = '(?:half(?: an?)?|yarim|(?:a )?quarter of an|three quarters of an|ceyrek)'
const PART = (p) => (/^three/.test(p) ? 0.75 : /^(?:a )?quarter|^ceyrek/.test(p) ? 0.25 : 0.5)
const PIECE = `(?:\\d{1,2}:\\d\\d\\s*${HOUR}|\\d+h\\d+(?:m(?:in)?)?|${COUNT}\\s+(?:and\\s+a\\s+half|bucuk)\\s+${HOUR}|\\d+\\s+1/2\\s+${HOUR}|${COUNT}\\s*-?\\s*${HOUR}\\s+and\\s+a\\s+half|${HALF}\\s+${HOUR}|${COUNT}\\s*-?\\s*(?:${HOUR}|${MINUTE}))`
const EDGE = ['(?<![\\p{L}\\d.,:])', '(?![\\p{L}\\d])']
const SPAN = new RegExp(`${EDGE[0]}${PIECE}(?:\\s*(?:and|ve)?\\s*${EDGE[0]}${PIECE})*${EDGE[1]}`, 'giu')
/** "faster than 5 minutes", "the 24h view": a time the text speaks of, and not how long to work. */
const ABOUT = /(?:^|\s)(?:than|an?|the|this|that|under|below|over|every|each|last|past|per|after|older|son|her|gecen|su|bu)\s+$/
/** "a 3 hour run" is how long to work, "a 24h view" is not. */
const A_RUN = /^\s+(?:run|session|round)(?=\s*(?:$|[.,;!?]|(?:on|for|to|and|that|in|of|with|now|please)\s))/
const count = (n) => (/^\d/.test(n) ? Number(n.replace(',', '.')) : n.split(/[\s-]+/).reduce((sum, w) => sum + (TENS[w] ?? NUMBER[w]), 0))
function amount(span) {
  let sum = 0
  for (const [p] of span.matchAll(new RegExp(`${EDGE[0]}${PIECE}${EDGE[1]}`, 'giu'))) {
    const short = /^(\d+)[h:](\d+)/.exec(p)
    if (short) { sum += Number(short[1]) * 60 + Number(short[2]); continue }
    const half = new RegExp(`^${HALF}\\s`).test(p) ? PART(p) : count(new RegExp(`^${COUNT}`).exec(p)[0]) + (/\bhalf\b|\bbucuk\b|1\/2/.test(p) ? 0.5 : 0)
    sum += half * (new RegExp(`${HOUR}(?:\\s+and\\s+a\\s+half)?$`).test(p) ? 60 : 1)
  }
  return Math.round(sum)
}
/** The places of a text that say how long to work: [{at, end, minutes}]. One marked by "for" or "boyunca" beats the others. */
function times(text) {
  const t = folded(text)
  const all = [...t.matchAll(SPAN)].map((m) => ({ at: m.index, end: m.index + m[0].length, minutes: amount(m[0]), marked: /(?:^|\s)(?:for|within|in|during|stop\s+after)(?:\s+(?:the\s+next|an?))?\s+$/.test(t.slice(0, m.index)) || /^\s+boyunca/.test(t.slice(m.index + m[0].length)), about: ABOUT.test(t.slice(0, m.index)) && !(/(?:^|\s)an?\s+$/.test(t.slice(0, m.index)) && A_RUN.test(t.slice(m.index + m[0].length))) }))
  const real = all.filter((x) => x.marked || !x.about)
  return real.some((x) => x.marked) ? real.filter((x) => x.marked) : real
}
/** Minutes in a text, or null: "5h", "1h30", "two and a half hours", "iki buçuk saat". Two different ones are no answer: they are refused. */
export function minutesIn(text) {
  const found = [...new Set(times(text).map((x) => x.minutes))]
  if (found.length > 1) throw new Error(`two durations are named (${found.join(' and ')} minutes): say one, or give it as --for 2h`)
  return found[0] ?? null
}
/** What a wish is mainly about. sides: of perspectives.mjs, where the look begins and what goes first; nothing is left out for it. */
export const FOCUS = {
  self: { words: /\b(improve|develop|optimi[sz]e|better) yourself\b|\byour (engineering|reasoning|thinking|intelligence|learning)\b|\b(your|its) own (engineering|effectiveness|way|skills?|judge?ment|reasoning|work(ing|flows?)?|abilities|capabilities|code)\b|\bway of working\b|\bstarter kit\b|\bai-kit\b|(?<!\p{L})kendini (\p{L}+ )?(geliştir|iyileştir)|(?<!\p{L})kendi (çalışma(?!\s*,|\s*$)|beceri|kod|yöntem)|çalışma biçimi|mühendislik zek[aâ]/iu, sides: [] },
  experience: { words: /\b(ui|ux|interface|design|screens?|look and feel|layout|usability|accessib\w*|visual\w*)\b|arayüz|tasarım|ekran/i, sides: ['experience'] },
  features: { words: /\b(features?|capabilit\w+|innovat\w+|new functions?)\b|özellik|yenilik/i, sides: ['product', 'innovation'] },
  performance: { words: /\b(performance|faster|speed\w*|slow\w*|latency)\b|\bhız|yavaş/i, sides: ['performance'] },
  reliability: { words: /\b(reliab\w*|stab\w*|bugs?|robust\w*|errors?|tests?)\b|hata|güvenilir/i, sides: ['reliability'] },
  simplification: { words: /\b(simplif\w*|clean\s?up|remove|dead code|refactor\w*)\b|sadeleş|temizle/i, sides: ['simplification', 'architecture'] },
}
export const focusOf = (text) => Object.keys(FOCUS).find((k) => FOCUS[k].words.test(text ?? '')) ?? null
/** "Improve this project for 5 hours." -> {minutes: 300, goal: "Improve this project"} */
export function wish(text, given) {
  const minutes = given === undefined ? minutesIn(text) : null
  let rest = String(text ?? '')
  for (const x of times(rest).reverse()) rest = `${rest.slice(0, x.at).replace(/\s*\b(for|within|in|during)?\s*(the next)?\s*$/i, '')} ${rest.slice(x.end).replace(/^\s*boyunca/i, '')}`
  const goal = rest.replace(/\s+([.,;])/g, '$1').replace(/\s+/g, ' ').replace(/[\s.,;]+$/, '').trim()
  return { minutes, goal: goal || null, focus: focusOf(goal) }
}

/** A long run may do more than a short one, in the proportion the owner set for the usual time. Never less than the settings. */
export function scaled(a, minutes) {
  const f = Math.max(1, minutes / a.maxMinutes)
  return { maxMinutes: minutes, ...Object.fromEntries(['maxTasks', 'maxLines', 'maxSteps'].map((k) => [k, Math.round(a[k] * f)])) }
}

/** Without records: minutes by effort 1 to 5. A guess to begin with; every finished task corrects it. */
const USUAL = [0, 10, 20, 40, 75, 120]
/**
 * Minutes a task of this effort will take here. Tasks of the same effort first, all of them otherwise, by how they
 * compared with the guess. Those that were given up count as well: their time was spent, too.
 * One or two move the guess part of the way; from three on they are believed.
 */
export function expected(effort, attempts = []) {
  const usual = USUAL[Math.min(5, Math.max(1, Math.round(effort || 2)))]
  const seen = attempts.filter((a) => a.effort && a.minutes >= 1 && a.state !== 'rejected').slice(-60)
  const same = seen.filter((a) => a.effort === effort)
  const from = same.length >= 3 ? same : seen
  if (!from.length) return { minutes: usual, from: 0 }
  const ratio = Math.min(4, Math.max(0.2, median(from.map((a) => a.minutes / USUAL[Math.min(5, Math.max(1, a.effort))]))))
  return { minutes: Math.max(3, Math.round(usual * ratio ** Math.min(1, from.length / 3))), from: from.length }
}
/** Minutes for the last full check, the notes and the report. */
export const reserve = (max) => Math.round(Math.min(30, max * 0.1))
/** Below this nothing new is begun or looked for. */
export const least = (max) => Math.min(10, max * 0.15)
