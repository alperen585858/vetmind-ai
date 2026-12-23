// Judges two ways of doing the same thing by several measures at once. Pure counting: how the numbers came
// about, and whether the tasks were fair, is the business of whoever calls it.
//   improved      better in what matters, worse in nothing that may not get worse, and unlikely to be chance
//   equivalent    enough tasks, and no difference worth the name; what is dearer is then not worth keeping
//   worse         something got worse that may not, or more was lost than won
//   inconclusive  too few tasks, or they do not agree. This is an answer, and the most frequent one
const mean = (list) => list.reduce((n, x) => n + x, 0) / Math.max(1, list.length)
export const median = (list) => { const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

/** hard: may never be paid with. cost: what it takes, not what comes out. weight: changed by `experiments.priorities`. */
export const METRICS = {
  correct: { up: true, hard: true, rate: true, weight: 5, what: 'share of the checks that pass' },
  accepted: { up: true, hard: true, rate: true, weight: 4, what: 'all checks pass' },
  first: { up: true, rate: true, weight: 3, what: 'accepted at the first try' },
  quality: { up: true, rate: true, weight: 3, what: 'findings of a reviewer, fewer and lighter' },
  asked: { up: false, hard: true, weight: 3, what: 'times a person had to step in' },
  corrections: { up: false, weight: 2, what: 'corrections after it was called done' },
  tries: { up: false, weight: 2, what: 'attempts until it was accepted' },
  upkeep: { up: true, weight: 2, what: 'how easy it is to keep, 1 to 5, judged' },
  value: { up: true, weight: 2, what: 'use for those it is made for, 1 to 5, judged' },
  creativity: { up: true, weight: 1, what: 'ideas beyond the obvious, 1 to 5, judged' },
  minutes: { up: false, cost: true, weight: 1, what: 'time' },
  tokens: { up: false, cost: true, weight: 1, what: 'tokens, where the runtime shows them' },
  lines: { up: false, cost: true, weight: 1, what: 'changed lines' },
  given: { up: false, cost: true, weight: 1, what: 'files and lessons handed to a task' },
  context: { up: false, cost: true, weight: 1, what: 'characters of instructions that have to be read' },
}

/** How often a difference this large comes up when both ways are equally good. Exact for few tasks. */
export function chance(a, b, paired) {
  if (paired) {
    const d = a.map((x, i) => x - b[i]).filter((x) => x)
    const sum = Math.abs(d.reduce((n, x) => n + x, 0))
    if (!d.length) return 1
    if (d.length > 14) return tail(sum / Math.sqrt(d.reduce((n, x) => n + x * x, 0)))
    let hit = 0
    for (let m = 0; m < 2 ** d.length; m++) if (d.reduce((n, x, i) => n + ((m >> i) & 1 ? x : -x), 0) >= sum - 1e-9) hit++
    return hit / 2 ** d.length
  }
  const all = [...a, ...b]
  const gap = Math.abs(mean(a) - mean(b))
  if (all.length > 16) {
    // Too many ways to split them to try each, so 20,000 are drawn, the same ones every time. A formula for large
    // groups would be wrong here: with three tasks on one side it finds certainty where there is none.
    let seed = 2463534242
    const draw = (n) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n }
    const up = mean(a) >= mean(b) ? 1 : -1
    const pool = [...all]
    const total = all.reduce((s, x) => s + x, 0)
    let hit = 1
    for (let t = 0; t < 20_000; t++) {
      let sum = 0
      for (let i = 0; i < a.length; i++) { const j = i + draw(pool.length - i); [pool[i], pool[j]] = [pool[j], pool[i]]; sum += pool[i] }
      if (up * (sum / a.length - (total - sum) / b.length) >= gap - 1e-9) hit++
    }
    return hit / 20_001
  }
  let hit = 0; let n = 0
  const total = all.reduce((s, x) => s + x, 0)
  for (let m = 0; m < 2 ** all.length; m++) {
    let size = 0; let sum = 0
    for (let i = 0; i < all.length; i++) if ((m >> i) & 1) { size++; sum += all[i] }
    if (size !== a.length) continue
    n++
    const apart = sum / a.length - (total - sum) / b.length
    if ((mean(a) >= mean(b) ? apart : -apart) >= gap - 1e-9) hit++
  }
  return hit / n
}
const tail = (z) => { const t = 1 / (1 + 0.2316419 * z); return 0.3989423 * Math.exp((-z * z) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))) }

/** One measure: {name, with, without, n, word: better | worse | same | unclear, chance}. null when nobody measured it. */
function one(name, a, b, o) {
  const m = METRICS[name]
  const has = (x) => Number.isFinite(x?.[name])
  let [x, y] = [a, b]
  if (o.paired) { const both = a.map((r, i) => [r, b[i]]).filter(([r, s]) => has(r) && has(s)); x = both.map(([r]) => r); y = both.map(([, s]) => s) } else { x = a.filter(has); y = b.filter(has) }
  const n = Math.min(x.length, y.length)
  if (!n) return null
  const [p, q] = [x.map((r) => r[name]), y.map((r) => r[name])]
  const gain = (mean(p) - mean(q)) * (m.up ? 1 : -1)
  const small = Math.abs(gain) <= (m.rate ? 0.05 : 0.1 * Math.max(Math.abs(mean(q)), 1e-9)) + 1e-9
  const by = chance(p, q, o.paired)
  // Equal on average and different in every second task is no equality.
  const split = o.paired && m.rate && p.filter((x, i) => x !== q[i]).length > 0.2 * n
  const word = small ? (n >= o.minPairs && !split ? 'same' : 'unclear') : n >= 3 && by <= o.maxChance ? (gain > 0 ? 'better' : 'worse') : 'unclear'
  return { name, with: round(mean(p)), without: round(mean(q)), n, word, gain, small, chance: round(by) }
}
const round = (x) => Math.round(x * 100) / 100

/**
 * a: runs with the new way, b: without it, each {metric: number}. paired: a[i] and b[i] did the same task.
 * o: {priorities, maxChance, minPairs}. Costs count only after the outcome: cheap and wrong is wrong.
 */
export function weigh(a, b, { paired = false, priorities = {}, maxChance = 0.1, minPairs = 5 } = {}) {
  const weight = (m) => priorities[m] ?? METRICS[m].weight
  const all = Object.keys(METRICS).filter((m) => weight(m) > 0 || METRICS[m].hard).flatMap((m) => one(m, a, b, { paired, maxChance, minPairs }) ?? [])
  const hard = all.filter((m) => METRICS[m.name].hard)
  const outcome = all.filter((m) => !METRICS[m.name].cost)
  const sum = (list) => list.reduce((n, m) => n + (m.word === 'better' ? 1 : m.word === 'worse' ? -1 : 0) * weight(m.name), 0)
  const say = (verdict, why) => ({ verdict, why, pairs: Math.min(a.length, b.length), metrics: all.map(({ gain, small, ...m }) => m) })
  const names = (list) => list.map((m) => m.name).join(', ')
  if (!hard.some((m) => ['correct', 'accepted'].includes(m.name))) return say('inconclusive', 'nobody measured whether the results are right')
  const lost = hard.filter((m) => m.word === 'worse')
  if (lost.length) return say('worse', `${names(lost)} got worse, and nothing pays for that`)
  const [won, cost] = [sum(outcome), sum(all.filter((m) => METRICS[m.name].cost))]
  const doubt = hard.filter((m) => m.word === 'unclear' && !m.small && m.gain < 0)
  if (won < 0) return say('worse', `${names(outcome.filter((m) => m.word === 'worse'))} got worse`)
  if (won > 0 && doubt.length) return say('inconclusive', `${names(outcome.filter((m) => m.word === 'better'))} got better, but ${names(doubt)} may have got worse`)
  if (won > 0) return won + cost > 0 ? say('improved', `${names(outcome.filter((m) => m.word === 'better'))} got better${cost < 0 ? `, for more ${names(all.filter((m) => METRICS[m.name].cost && m.word === 'worse'))}` : ''}`) : say('equivalent', 'what was won is not worth what it costs')
  const [up, down] = ['better', 'worse'].map((w) => outcome.filter((m) => m.word === w))
  if (up.length && down.length) return say('inconclusive', `${names(up)} got better and ${names(down)} worse, with the same weight: a priority has to say which counts more`)
  const open = outcome.filter((m) => m.word === 'unclear')
  if (open.length) return say('inconclusive', `${Math.min(a.length, b.length)} tasks on each side do not settle ${names(open)}`)
  const full = hard.filter((m) => ['correct', 'accepted'].includes(m.name)).every((m) => m.with === 1 && m.without === 1)
  const easy = full ? '; both sides got everything right, so the tasks may be too easy to show a difference' : ''
  if (cost > 0) return say('improved', `as good, for less ${names(all.filter((m) => METRICS[m.name].cost && m.word === 'better'))}${easy}`)
  return say('equivalent', `no difference in the result${cost < 0 ? `, for more ${names(all.filter((m) => METRICS[m.name].cost && m.word === 'worse'))}` : ''}${easy}`)
}
export const table = (r) => r.metrics.map((m) => `  ${m.name}: ${m.with} with it, ${m.without} without, ${m.word}${['better', 'worse', 'unclear'].includes(m.word) && m.with !== m.without ? ` (by chance in ${Math.round(m.chance * 100)} of 100)` : ''}`).join('\n')

/** What somebody who did not write it looks for. The same list wherever a result is judged and improved. */
export const ASPECTS = ['incorrect', 'missing requirement', 'unsupported assumption', 'needless complexity', 'wasted context', 'poor implementation', 'repeated mistake', 'regression risk', 'can be simpler']
const text = (v) => typeof v === 'string' && v.trim().length > 0
export const REVIEW = `{"by": "who judged, not the author", "findings": [{"aspect": "${ASPECTS.join(' | ')}", "serious": true, "at": "file:line, a command, or the sentence meant", "what": "what is wrong", "change": "the smallest change that answers it"}], "ratings": {"upkeep": 1, "value": 1, "creativity": 1}}`
/** Refuses a judgement without a place: it cannot be checked, and nobody can act on it. */
export function judgement(d) {
  if (!text(d?.by) || !Array.isArray(d.findings)) throw new Error(`a judgement is ${REVIEW}`)
  if (/^(me|self|author|optimizer|the author)$/i.test(d.by.trim())) throw new Error('"by": whoever wrote it does not judge it')
  for (const f of d.findings) {
    if (!ASPECTS.includes(f?.aspect)) throw new Error(`"aspect" is one of: ${ASPECTS.join(', ')}`)
    if (!text(f.at) || !text(f.what)) throw new Error('a finding needs "at" and "what"')
  }
  const ratings = Object.fromEntries(Object.entries(d.ratings ?? {}).filter(([k, v]) => ['upkeep', 'value', 'creativity'].includes(k) && v >= 1 && v <= 5))
  const findings = d.findings.slice(0, 12).map((f) => ({ aspect: f.aspect, serious: f.serious === true, at: f.at.slice(0, 200), what: f.what.slice(0, 300), ...(text(f.change) ? { change: f.change.slice(0, 300) } : {}) }))
  return { by: d.by.slice(0, 80), findings, ratings, quality: Math.max(0, 1 - findings.reduce((n, f) => n + (f.serious ? 0.4 : 0.1), 0)) }
}
