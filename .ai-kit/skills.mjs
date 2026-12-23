// The skills of this project: what each is for, where two of them say the opposite or the same, and which few
// of them serve one task. Nothing is loaded from here; a task only gets names, and when to open them.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, config, globPattern } from './lib.mjs'
import { relation, wordsOf } from './memory.mjs'
import { FACE, load } from './state.mjs'

/** What each skill of the kit contributes. Two with the same part are alternatives, not a team. */
const PART = { 'hard-question': 'cause', investigate: 'look', 'weigh-options': 'decide', 'plan-work': 'plan', optimize: 'measure', 'improve-codebase': 'find', improve: 'run', 'finish-batch': 'close', 'parallel-work': 'split', remember: 'learn', 'evolve-skills': 'evolve', 'design-interface': 'show', 'engineering-auditor': 'audit', dashboard: 'watch' }
/** A measured loop looks for what limits the result in each round, so it needs no second method for the cause. */
const COVERS = { optimize: ['cause'], 'plan-work': ['look'] }
export const KIT_SKILLS = new Set(Object.keys(PART))

export function read(text) {
  const head = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  const fields = Object.fromEntries((head?.[1] ?? '').split('\n').flatMap((l) => { const m = /^([\w-]+):\s*(.*)$/.exec(l); return m ? [[m[1], m[2].trim()]] : [] }))
  return { fields, body: head ? text.slice(head[0].length) : text }
}
/** [{name, description, manual, text, path}] of the installed skills, or agents. */
export function installed(root = ROOT, what = 'skills') {
  const dir = join(root, '.claude', what)
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((entry) => {
    const path = what === 'skills' ? `.claude/skills/${entry}/SKILL.md` : `.claude/agents/${entry}`
    if (!path.endsWith('.md') || !existsSync(join(root, path))) return []
    const text = readFileSync(join(root, path), 'utf8')
    const { fields } = read(text)
    return [{ name: what === 'skills' ? entry : entry.replace(/\.md$/, ''), description: fields.description ?? '', manual: fields['disable-model-invocation'] === 'true', text, path }]
  })
}
/** Sentences long enough to say something, without commands and markup. */
export const sentences = (text) => read(text).body.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/^!`.*$/gm, '').replace(/`[^`\n]*`/g, '').split(/\n+|(?<=[.!?])\s+/).map((s) => s.replace(/^[\s#>*-]*(\d+\.)?\s*/, '').replace(/\*\*/g, '').trim()).filter((s) => wordsOf(s).size >= 4)
/** Pairs of sentences that say the opposite, or the same. Compares words and negation, not meaning, so nearly all
 * words have to be shared: a contradiction that is none would stop a good text. One in other words is not seen. */
export function clashes(a, b, what = 'opposite') {
  const record = (lesson) => ({ lesson, when: ['*'] })
  const close = (x, y) => { const [p, q] = [wordsOf(x), wordsOf(y)]; return [...p].filter((w) => q.has(w)).length / Math.max(p.size, q.size) >= 0.7 && (what === 'same' || Math.min(p.size, q.size) >= 5) }
  return sentences(a).flatMap((x) => sentences(b).filter((y) => close(x, y) && relation(record(x), record(y)) === what).map((y) => [x, y]))
}

/** Whether a skill with these conditions is for this task: its kind, its place, or what it speaks of. */
export function applies(when, task) {
  if (when.all) return 'every task'
  const about = wordsOf(`${task.title ?? ''} ${task.problem ?? ''}`)
  const kinds = when.kinds ?? []
  const globs = when.files ?? []
  const topics = (when.topics ?? []).filter((t) => wordsOf(t).size)
  if (kinds.length && kinds.includes(task.kind)) return `work of the kind ${task.kind}`
  const at = (task.files ?? []).map((f) => f.replace(/^new:/, '')).find((f) => globs.some((g) => f === g || globPattern(g).test(f)))
  if (at) return `it was learned at ${at}`
  const topic = topics.find((t) => [...wordsOf(t)].every((w) => [...about].some((x) => x === w || (w.length > 4 && x.startsWith(w.slice(0, -1))))))
  return topic ? `it is about ${topic}` : null
}
/** Versions under trial, and the conditions of those that were activated: from evolve.mjs. */
const evolved = (root) => Object.values(load('evolution', { items: {} }, root)?.items ?? {})
const tries = (x, task) => x.state === 'experimental' && !!task && x.trials.some((t) => t.task === task && t.arm === 'with')
/** A wording of the kit, or the one that replaced it here: for everybody when the owner activated it, for one task on trial. */
export function wording(key, original, task = null, root = ROOT) {
  const mine = evolved(root).filter((x) => x.target === key)
  return (mine.find((x) => tries(x, task)) ?? mine.find((x) => x.state === 'active'))?.versions.at(-1).text ?? original
}

/**
 * The skills for one task: one that leads, and others only where they add a part it lacks, fit into the room and
 * contradict nothing. f: the facts of reason.mjs, with `learned` records. At most `reasoning.maxSkills`.
 */
export function skillsFor(f, level, root = ROOT, c = config()) {
  const all = installed(root)
  const found = []
  const add = (name, why, weight, more = {}) => {
    const s = all.find((x) => x.name === name) ?? (more.trial ? { name, text: more.text } : null)
    if (s && !found.some((x) => x.name === name)) found.push({ name, why, weight, part: PART[name] ?? 'how', text: s.text, ...more })
  }
  const puzzling = f.failures >= 2 || (['repeated failure', 'unstable check'].includes(f.kind) && level !== 'direct')
  for (const x of evolved(root)) {
    const why = applies(x.applies, f)
    if (!why || /:/.test(x.name) || x.kind === 'improve agent') continue
    const name = x.target ?? x.name
    if (tries(x, f.task)) add(name, why, 5, { trial: x.id, text: x.versions.at(-1).text })
    else if (x.state === 'active' && x.kind === 'new skill') add(name, why, 5)
  }
  if (f.kind === 'performance') add('optimize', 'only a measured gain is kept', 6)
  if (['user experience', 'accessibility', 'new feature', 'missing functionality', 'incomplete workflow'].includes(f.kind) && (f.files ?? []).some((p) => FACE.test(p))) add('design-interface', 'people see the result, so it is looked at and not only read', f.kind === 'user experience' ? 5.5 : 3.5)
  if (puzzling) add('hard-question', 'the cause is not known yet, and more than one is plausible', 6)
  if (f.effort >= 4 || f.requirements > 4) add('plan-work', 'several steps, each with its own check', 4)
  if (level === 'advanced') add('weigh-options', 'the choice matters more than the typing', 4.5)
  if (f.users >= 4) add('investigate', 'what depends on it, without reading all of it here', 2)
  for (const l of f.learned ?? []) if (l.skill) add(l.skill, l.why, 3)
  // A skill of the project itself, when its description speaks of the same things.
  const about = wordsOf(`${f.title ?? ''} ${f.problem ?? ''} ${(f.files ?? []).join(' ')}`)
  for (const s of all.filter((x) => !KIT_SKILLS.has(x.name) && !x.manual)) {
    const common = [...wordsOf(`${s.name} ${s.description}`)].filter((w) => about.has(w))
    if (common.length >= 3) add(s.name, `its description speaks of ${common.slice(0, 3).join(', ')}`, 3 + Math.min(common.length, 6) * 0.3)
  }
  found.sort((a, b) => b.weight - a.weight)
  const out = []
  let room = c.reasoning.maxSkillChars
  for (const s of found) {
    const covered = out.flatMap((x) => [x.part, ...(COVERS[x.name] ?? [])])
    // The first one leads whatever its size. A second way of doing the same part would be a choice, not help.
    if (out.length && (out.length >= c.reasoning.maxSkills || (s.part !== 'how' && covered.includes(s.part)) || s.text.length > room || out.some((x) => clashes(x.text, s.text).length || (s.part === 'how' && x.part === 'how' && clashes(x.text, s.text, 'same').length >= 3)))) continue
    room -= s.text.length
    out.push(s)
  }
  return out.map(({ name, why, trial }, i) => ({ name, why, ...(i ? { supports: out[0].name } : {}), ...(trial ? { trial } : {}) }))
}
/** The same, as sentences for whoever does the work. */
export const skillLines = (f, level, root = ROOT, c = config()) => skillsFor(f, level, root, c).map((k) => (k.trial ? `Skill \`${k.name}\`, a version on trial: ${k.why}. Read it with \`node .ai-kit/evolve.mjs show ${k.trial} --text\`, instead of an installed one of that name, and name it in --skills if you followed it.` : `Skill \`${k.name}\`: ${k.why}. ${k.supports ? `Only if \`${k.supports}\` leaves that open` : 'Load it when you get there, not before'}.`))
