// Whether an idea deserves the hours it costs: what has to be known about the product first, which ways of thinking
// fit a problem, what a larger proposal has to answer, and how often the judgement was right afterwards.
// Counted or checked here is only the form and the outcome. Whether a thought is good, no script can say.

/* ---------- The product ---------- */

/** Asked once and kept with context.mjs, with the lines they rest on: an answer whose lines changed is asked again. */
export const QUESTIONS = {
  purpose: 'What does this product do, for whom, and what do they come to get done?',
  journey: 'The main journey from the first step to the result: where does it stop, repeat itself or lead outside?',
  hidden: 'What can it already do that few will find, and which data does it keep without using it?',
  limits: 'Which limits are real (law, data, platform, promise to users), and which are only how it was once built?',
  doubt: 'Which decision about the product would you not take again today, and what speaks for it all the same?',
  lever: 'Which one thing, added or taken away, would make it worth much more to those who use it?',
}
/** kept: answers of context.mjs. @returns {known: [{key, answer, state}], open: [key]} */
export function understanding(kept) {
  const of = (key) => kept.find((a) => a.question === QUESTIONS[key])
  const known = Object.keys(QUESTIONS).filter((k) => of(k) && of(k).state !== 'outdated').map((key) => ({ key, answer: of(key).answer, state: of(key).state }))
  return { known, open: Object.keys(QUESTIONS).filter((k) => !known.some((x) => x.key === k)).map((key) => ({ key, outdated: !!of(key) })) }
}
export function understandingText({ known, open }) {
  return [
    ...known.map((x) => `- ${QUESTIONS[x.key]}\n  ${x.answer}${x.state === 'holds' ? '' : ` (${x.state})`}`),
    open.length ? `${known.length ? 'Still open' : 'Nobody has written this down yet'}. Answer what your look shows anyway, from the code and the running product, and keep it, so that it is not asked again: \`node .ai-kit/context.mjs keep <file>\` {"question": "<exactly these words>", "answer": "...", "sources": ["src/a.js:10-24"]}\n${open.map((x) => `- ${QUESTIONS[x.key]}${x.outdated ? ' (the old answer rests on lines that changed)' : ''}`).join('\n')}` : '',
  ].filter(Boolean).join('\n')
}

/* ---------- Ways of thinking ---------- */

/** when: what has to be known about a task (facts of reason.mjs). The first that fit are named, at most three. */
const LENSES = [
  ['from the ground up', (f) => f.failures >= 2, 'Two ways failed. What must be true whatever is built, and which part of the present way is only habit? Build up from the first.'],
  ['cause, not coincidence', (f) => ['bug', 'performance', 'reliability', 'repeated failure', 'unstable check'].includes(f.kind) || f.failures === 1, 'What would you see if your cause were wrong? Look for exactly that before you repair.'],
  ['the way of a person', (f) => ['user experience', 'accessibility', 'incomplete workflow'].includes(f.kind), 'What did they do just before, what do they do next, and what can they not know here? Follow it to the end, not only on this screen.'],
  ['without it', (f) => f.adds || (f.impact >= 4 && f.effort >= 3), 'If this were never built, who would notice within a month? Which removal or better use of what exists gives most of it?'],
  ['the second consequence', (f) => f.users >= 4 || f.structural || ['medium', 'high'].includes(f.risk), 'What will those who rely on it do differently afterwards, and what does that change for the next one?'],
  ['the whole', (f) => f.structural || (f.files ?? []).length > 4, 'Which loop or shared knowledge keeps this problem alive? A change there may make most of the places unnecessary.'],
  ['what you have not seen', (f) => (f.proof !== undefined && f.proof < 0.7) || f.unproved, 'Name what you believe without having seen it. Do the cheapest look that could prove you wrong, first.'],
  ['from the side', (f) => f.failures === 1 || f.kind === 'innovation', 'Turn it round: what if the need disappeared instead of being served? Which other part of the product has solved something like it?'],
]
export const lenses = (f) => LENSES.filter(([, when]) => when(f)).slice(0, 3).map(([name, , ask]) => `${name}: ${ask}`)

/* ---------- Larger proposals ---------- */

/** What an addition or a day of work has to answer, and a small repair has not. adds: see TYPES of backlog.mjs. */
export const large = (x, adds) => !!adds || x.effort >= 3
const text = (v) => typeof v === 'string' && v.trim().length > 0
// They fit every product, so they need more to stand on than the wish for them.
const COMMON = /\b(dark mode|dashboards?|chat ?bots?|ai (assistant|chat)|gamif\w+|badges|notification cent(er|re)|onboarding tour|improve (the )?(ui|ux|performance|code|design|usability)|moderni[sz]e|add (more )?(features|animations|tests))\b/i
export const CLAIMS = ['verified', 'inferred', 'idea', 'market guess']
/** places: files the evidence quotes. @returns what is missing or speaks against it. */
export function objections(x, { adds = false, places = 0 } = {}) {
  const out = []
  const common = COMMON.exec(x.title ?? '')
  if (common && !text(x.goal) && places < 2) out.push(`"${common[0]}" fits any product. Quote two places that show why this one needs it, or name the "goal" it serves`)
  if (x.outside !== undefined) {
    if (!Array.isArray(x.outside) || x.outside.some((k) => !text(k?.text) || !CLAIMS.includes(k.is))) out.push(`outside: [{"text", "is": "${CLAIMS.join(' | ')}", "source"}]`)
    else for (const k of x.outside) if (k.is === 'verified' && !/^https?:\/\/\S+$/.test(k.source ?? '')) out.push(`outside "${k.text}": verified needs the address where it was read; otherwise it is inferred, an idea or a market guess`)
  }
  if (!large(x, adds)) return out
  if (!text(x.nothing)) out.push('nothing: what happens, and to whom, if this is not done. If little, leave the idea out')
  if (!text(x.success)) out.push('success: what can be seen or measured afterwards that shows it was worth it, and when. Passing tests is not that')
  if (!Array.isArray(x.mustNot) || !x.mustNot.length || !x.mustNot.every(text)) out.push('mustNot: at least one case in which it has to refuse, or something that has to stay as it is')
  if (x.effort >= 3 && Math.max(x.value ?? 0, x.impact ?? 0) < x.effort - 1) out.push(`effort ${x.effort} for value ${x.value} and impact ${x.impact}: by your own ratings doing nothing is better. Find the part of it that is worth its price`)
  return out
}
/** Why somebody who looked dropped an idea. Kept, so that the next look does not have it again. */
export const REASONS = ['superficial', 'unsupported', 'not our aim', 'too complicated', 'helps nobody', 'exists already', 'costs more than it gives', 'too early']
/** What has to be asked once more before a larger thing is built: the answer may have changed since it was written. */
export const BEFORE = [
  'Does it solve the problem named above, or the place where it shows?',
  'What exists here that could carry it? Look before you write.',
  'What is the smallest version that the person named above would call better? Build that.',
  'What will have to be kept up, explained or migrated because of it in a year?',
]

/* ---------- Afterwards ---------- */

/** What a task text can lack. Whoever worked with it says so with --missing "places: the route was not named". */
export const PARTS = ['context', 'evidence', 'limits', 'criteria', 'places', 'aim']
export function lacking(said) {
  if (said === undefined) return null
  const m = /^\s*(\w+)\s*:\s*(\S[\s\S]*)$/.exec(said)
  if (!m || !PARTS.includes(m[1].toLowerCase())) throw new Error(`--missing "<part>: what the task text did not say"; part is one of ${PARTS.join(', ')}`)
  return { part: m[1].toLowerCase(), what: m[2].trim().slice(0, 200) }
}
const share = (n, of) => `${n} of ${of}`
const middle = (list) => { const s = [...list].sort((a, b) => a - b); return s[s.length >> 1] }
/**
 * How the judgement did, from finished tasks that began as ideas of this kit: right problem, right size, complete text,
 * and whether somebody saw that it was worth it. Only counts, and none of them says why.
 */
export function judged(attempts) {
  const all = attempts.filter((a) => a.idea)
  if (!all.length) return []
  const n = (f) => all.filter(f).length
  const sized = attempts.filter((a) => a.expected && a.minutes >= 1 && a.state === 'done')
  const lacks = all.filter((a) => a.missing)
  const worth = all.filter((a) => a.state === 'done' && a.large)
  return [
    `${all.length} ideas were taken up: ${n((a) => a.state === 'done')} built, ${n((a) => a.state === 'rejected')} turned out not to be true or not worth it, ${n((a) => a.state === 'blocked')} not finished`,
    sized.length >= 3 ? `time: half of ${sized.length} tasks took more than ${Math.round(100 * middle(sized.map((a) => a.minutes / a.expected)))}% of what was expected` : '',
    lacks.length ? `the task text lacked something in ${share(lacks.length, all.length)}: ${PARTS.map((p) => [p, lacks.filter((a) => a.missing.part === p).length]).filter(([, k]) => k).map(([p, k]) => `${p} ${k}`).join(', ')}` : '',
    worth.length ? `whether it was worth it, was seen in ${share(worth.filter((a) => a.useful?.seen).length, worth.length)} larger ones; of the rest nobody knows` : '',
  ].filter(Boolean)
}
