// Who is needed for one step of a plan, what they get to read, and which model the call names. A role is a few
// sentences in the task, not an agent that has to be kept: installed agents and skills are used where they fit.
import { redact } from './integrity.mjs'
import { config, isPrivate, isTest, matches } from './lib.mjs'
import { line, lessons, relevant } from './memory.mjs'
import { installed, skillsFor } from './skills.mjs'
import { outline } from './where.mjs'

/** reads: looks and answers, changes nothing. agent: the installed one that already works this way. */
export const ROLES = {
  'product strategist': { reads: true, agent: 'advisor', focus: 'Judge from the side of those who use it: what they can do afterwards that they cannot do now, and what could be left out.' },
  researcher: { reads: true, agent: 'lookup', focus: 'Answer the question from the code and its history. Say where you looked and found nothing.' },
  'software architect': { reads: true, agent: 'advisor', focus: 'Look at who depends on what. Prefer what exists; name what becomes hard to change later.' },
  'security reviewer': { reads: true, agent: 'advisor', focus: 'Look for a way in: input that is trusted, a check that can be passed by, data that leaves. Name the path, not the category.' },
  'independent auditor': { reads: true, agent: 'auditor', focus: 'Judge the finished, combined change against the request. Not one piece of it.' },
  'implementation engineer': { focus: 'Build it the way the neighbouring code does it. The smallest change that passes the check for the right reason.' },
  'UI/UX specialist': { focus: 'Cover empty, loading, error and long content, the keyboard and a narrow screen. Use the components and words that exist.' },
  'performance engineer': { focus: 'Measure first, change what limits the result, measure again. Report both numbers.' },
  'evaluation specialist': { focus: 'Write tests that fail when the behaviour breaks: break it once on purpose and see. Change no product code.' },
  'simplification specialist': { focus: 'Behaviour stays the same, and the existing tests pass untouched. Less code, fewer concepts; no new layer.' },
  'integration coordinator': { here: true, focus: 'Brings the results together. This is the session that holds the plan, never an agent.' },
}
const paths = (s) => (s.files ?? []).map((f) => f.replace(/^new:/, ''))

/** The role of a step: the one the plan names, or what its files and words say. */
export function roleOf(s, c = config()) {
  if (s.role) return s.role
  const files = paths(s)
  const says = (re) => re.test(s.do)
  if (!files.length) return says(/\b(secur|attack|permission|vulnerab)/i) ? 'security reviewer' : says(/\b(architect|design of|structure)/i) ? 'software architect' : says(/\b(users?|market|value|customers?)\b/i) ? 'product strategist' : 'researcher'
  if (files.every((f) => isTest(f, c))) return 'evaluation specialist'
  if (says(/\b(fast|faster|slow|speed|latency|performance|memory use)\b/i)) return 'performance engineer'
  if (says(/\b(simplif|remove|delete|merge the|deduplicat|dead code)/i)) return 'simplification specialist'
  if (files.some((f) => /\.(css|scss|less|vue|svelte|[jt]sx|html)$/.test(f))) return 'UI/UX specialist'
  return 'implementation engineer'
}
export const readsOnly = (s, c = config()) => !!ROLES[roleOf(s, c)]?.reads
/** The agent type of the call. Without the installed one, the platform's general agent with the same words. */
export function agentFor(s, root, c = config()) {
  const { agent, reads } = ROLES[roleOf(s, c)]
  if (agent === 'lookup') return c.guard.lookupAgent
  if (agent && installed(root, 'agents').some((a) => a.name === agent)) return agent
  return reads ? c.guard.lookupAgent : 'general-purpose'
}

/**
 * The model an agent call names, or null for the one the session has. Only the light one is ever named: Claude Code
 * lets a call choose a model, and nothing in it lets a session change its own. history: finished steps, see team.mjs.
 */
export function modelFor(s, { risk = 'low', tries = 0, history = [], c = config() } = {}) {
  const light = c.team.models.light
  if (!light) return { model: null, why: 'no light model is set' }
  if (tries) return { model: null, why: 'an attempt failed, so the model of the session' }
  if ((s.effort ?? 2) > 2 || risk !== 'low') return { model: null, why: risk === 'low' ? 'more than a small step' : `${risk} risk` }
  const role = roleOf(s, c)
  if (['software architect', 'security reviewer', 'product strategist', 'performance engineer', 'independent auditor'].includes(role)) return { model: null, why: `${role}: the judgement is the work` }
  const same = history.filter((h) => h.role === role && h.model === light).slice(-10)
  const first = same.filter((h) => h.result === 'accepted' && h.tries === 0).length
  if (same.length >= 3 && first / same.length < 0.5) return { model: null, why: `${light} was right at the first try in ${first} of ${same.length} steps like this` }
  return { model: light, why: 'small, low risk, and a check tells whether it worked' }
}

const RESULT = `{"did": "what you did, one or two sentences", "decisions": ["what others have to follow, with the reason"],
 "evidence": [{"text": "what was seen", "source": "src/file:12 or the command"}], "found": ["what the next step has to know"],
 "uncertain": ["what you did not check"], "blocked": "only when it cannot be done: what is missing"}`
/** Everything one agent needs and nothing else. What it does not say, it does not know, so it has to be true. */
export function brief(p, s, { root, repo, folder = null, token, port = null, tries = [], different = null, others = [], c = config() }) {
  const role = roleOf(s, c)
  const reads = readsOnly(s, c)
  const files = paths(s)
  // A private file is named by nobody, not even to say that it exists.
  const open = (f) => !isPrivate(f, c)
  const known = repo.paths.filter((f) => open(f) && files.some((g) => f === g || matches(f, [g]) || f.startsWith(`${g.replace(/\/$/, '')}/`)))
  const before = (s.after ?? []).map((a) => p.steps.find((x) => String(x.id) === String(a))).filter((x) => x?.result)
  // What somebody already found out about these places is not looked up a second time.
  const told = [...new Set([...before, ...p.steps.filter((x) => x.result && x !== s && paths(x).some((f) => files.includes(f)))])]
  const skills = skillsFor({ title: s.do, problem: p.goal, files, kind: role === 'performance engineer' ? 'performance' : '', effort: Math.min(s.effort ?? 2, 3), failures: tries.length, requirements: 1 }, 'direct', root, c)
  const learned = relevant(lessons(root, c), { files, text: s.do, limit: 3, c })
  const list = (name, all) => (all.length ? `## ${name}\n${all.map((x) => `- ${x}`).join('\n')}` : '')
  // The outline goes first when there is too much: it can be looked up, the rest cannot.
  const parts = (outlines) => [
    `Step ${s.id} of a larger plan, for you alone. Handed out: ${token}`,
    `# ${s.do}\nThe plan it belongs to: ${p.goal}`,
    `You work as ${role}. ${ROLES[role].focus}`,
    s.needs ? `## Context\n${s.needs}` : '',
    list('Known already, do not look it up again', told.flatMap((x) => [`step ${x.id}: ${x.result.did}`, ...x.result.found, ...x.result.decisions.map((d) => `decided: ${d}`)])),
    list('Learned here before; check it before you rely on it', learned.map((l) => line(l, c))),
    list('Tried and failed', tries.map((t) => `${t.did} -> ${t.failed}`)),
    different ? `This time: ${different}` : '',
    reads ? '' : list('You may change', [...files, 'tests for these files']),
    others.length ? `Others are changing at this moment, so do not rely on how it looks there: ${others.join(', ')}` : '',
    outlines && known.length ? `## Where things are\n${known.slice(0, 6).map((f) => outline(f, repo.text(f)).split('\n').slice(0, 14).join('\n')).join('\n')}\nRead only the part you need.` : '',
    reads ? `## Done when\n${s.manual ?? s.check}\nYou change nothing. Every statement about the code has its place.`
      : `## Work\n- In your own checkout: ${folder}. Every path you edit begins with it, and commands start with \`cd ${folder} && \`.\n- Done when \`${s.check}\` passes there. You may not change that check or what it runs, unless it is one of your files. New tests are welcome; lines of existing ones stay.\n- Commit there. Do not push, switch branches, install packages, start agents or run the whole test suite; that happens once, for everything together.${port ? `\n- If you have to start a server, use port ${port} and stop it afterwards.` : ''}`,
    skills.length && !reads ? `If you get there, these skills of the project may help: ${skills.map((k) => `${k.name} (${k.why})`).join(', ')}` : '',
    s.deliverable ? `Deliver: ${s.deliverable}` : '',
    `## Your last message\nOnly this, as JSON, without a report of how you got there:\n${RESULT}\nIf it is larger than described, or needs a place you may not change: stop and say so in "blocked". That is a good result.`,
  ].filter(Boolean).join('\n\n')
  const full = redact(parts(true))
  return full.length <= c.team.maxBriefChars ? full : redact(parts(false))
}
