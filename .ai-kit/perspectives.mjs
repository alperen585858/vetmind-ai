// From which sides is this project worth looking at now, and where should one start? Reads what kind of
// project it is, picks a few perspectives, and gives each its questions and concrete places.
// Used by "discover.mjs look". A lead is a place to open, not a finding.
import { config, git, isCode, isPrivate, isTest, matches } from './lib.mjs'
import { isLivingDoc } from './docs.mjs'
import { SOURCE } from './hygiene.mjs'
import { daysSince } from './state.mjs'

const KIT = ['.ai-kit/**', '.claude/**']
const MARKUP = /\.(tsx|jsx|vue|svelte|html|erb|hbs|ejs|twig)$|\.blade\.php$/
export const SIDES = {
  product: ['What does the documentation promise, and what does the code do only halfway?', 'Follow one real task of a user from start to end: where does it stop, or continue outside the product?', 'What can be created but not corrected, found, exported or taken back?', 'What can it do already that hardly anybody will find, because nothing leads there or its name hides it?', 'Which limit in the code (length, count, role, language) would a real user run into first?', 'Which steps of the main task exist only because of how it was built, and could be decided, remembered or done for the user?'],
  experience: ['Open it running, at the width of a phone and of a desk: what does the eye meet first, and is that why people came?', 'What does somebody see while it loads, when it fails, when there is nothing yet, and after it worked?', 'Which message says that something failed, but not what to do next?', 'Can the main task be done with the keyboard alone, and is it readable to a screen reader?', 'Where must somebody type, remember or repeat what the system already knows?'],
  innovation: ['What does the product already store or compute that would answer a question its users ask elsewhere?', 'Which step that people repeat by hand could it do, or prepare for them to confirm?', 'What do good products for a similar job offer, and does it fit this one or only look impressive?', 'Which two existing parts would be worth more if they knew of each other?', 'What does the product take for granted about its users, their number, devices or habits? Which of that would not be decided so today?', 'What can this one do because of its data or its place that a general tool cannot?'],
  architecture: ['Which planned or frequent kind of change touches many places, and what would make it touch one?', 'Where does a lower layer know about a higher one, or two modules write the same data?', 'Which boundary exists only by agreement and has already been crossed?'],
  performance: ['Which operation grows with the number of users or records, and is it on a path people wait for?', 'What is fetched, computed or sent and then not used?', 'What is done one after the other although nothing depends on the order? Measure before proposing.'],
  reliability: ['What happens when the process stops in the middle, the same request comes twice, or a service does not answer?', 'Compare documents and code unit by unit: time zones, rounding, limits, permissions.', 'Which wrong result would nobody notice?'],
  simplification: ['Which feature, option or setting could go without anybody missing it, and what does it cost to keep?', 'Which layer only passes things on? Which general solution has one user?', 'Which two things do almost the same, so that one could replace both?'],
}

/** What is recognised, by content or by place. Scripts beside the product do not make it a command line tool. */
const TRAITS = {
  ui: { path: /\.(tsx|jsx|vue|svelte|html|storyboard|xaml)$/, text: /from ['"]react|\bSwiftUI\b|package:flutter|\btkinter\b|\bPyQt/ },
  server: { path: /(^|\/)(routes|controllers|routers)\//, text: /\bexpress\(\)|\bfastify\(|new Hono\b|\bFastAPI\(|\bFlask\(|\bcreateServer\(|http\.ListenAndServe|\bgin\.(Default|New)\(|actix_web|@RestController|NestFactory|Rails\.application/ },
  cli: { text: /\bprocess\.argv\b|\bargparse\b|\bclick\.command\b|cobra\.Command|\bclap::|\bsys\.argv\b|\bos\.Args\b/ },
  data: { path: /(^|\/)migrations\/|\.(sql|prisma)$/, text: /\bCREATE TABLE\b|\bsqlalchemy\b|@prisma\/client|\bmongoose\b|\bsequelize\b|\btypeorm\b|drizzle-orm|\bgorm\b|ActiveRecord::|models\.Model\b/ },
  outside: { text: /\b(fetch|axios(\.\w+)?|requests\.(get|post|put|delete)|httpx\.\w+|http\.Get|urlopen)\(/ },
}
const CALL = TRAITS.outside.text
/** Code without its patterns: what looks for "CREATE TABLE" stores nothing. Lines stay where they are. */
const withoutPatterns = (path, text) => (/\.[cm]?[jt]s$/.test(path) ? text.split('\n').map((l) => (l.length > 1000 || !l.includes('/') ? l : l.replace(/([=(,:[!&|?{};]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/g, '$1/ /'))).join('\n') : text)
/** re: on one line. then: must follow within a few lines. unless: must not stand nearby. file: must not stand in the file. */
const LEADS = [
  ['product', 'says itself that it is not finished', { re: /not implemented|coming soon|NotImplementedError|\bunimplemented!|\btodo!\(/i }],
  ['experience', 'image without a text for those who do not see it', { on: MARKUP, re: /<(img|Image)\b/, unless: /\balt=/ }],
  ['experience', 'reacts to a click and not to the keyboard', { on: MARKUP, re: /<(div|span|li|td|tr)\b[^>]*(onClick|@click|onclick|on:click)=/, unless: /role=|tabindex|onKey/i }],
  ['experience', 'the focus is made invisible', { re: /outline:\s*(none|0)\b|outline-none/, unless: /focus-visible|ring/, file: /:focus-visible\s*[{,]/ }],
  ['experience', 'loads data and never mentions an error', { on: MARKUP, re: /\b(fetch|useQuery|axios(\.\w+)?)\(/, file: /error|catch/i }],
  ['experience', 'stops everything with a browser dialog', { on: MARKUP, re: /(^|[^.\w])(window\.)?(alert|confirm|prompt)\(/ }],
  ['innovation', 'the documentation asks people to do this by hand', { docs: true, re: /\b(manually|by hand|copy and paste)\b/i }],
  ['performance', 'waits inside a loop', { re: /^\s*(for|while)\b|\.forEach\(/, then: /\bawait\b|\.(query|execute)\(/, unless: /for await/ }],
  ['performance', 'reads everything', { re: /\bSELECT \*(?!.*\b(LIMIT|WHERE)\b)|\bfindMany\(\s*\)|\.find\(\s*\{\s*\}\s*\)|\.objects\.all\(\)/i }],
  ['reliability', 'an error that nobody will see', { re: /catch\s*(\([^)]*\))?\s*\{\s*\}|\.catch\(\(\)\s*=>\s*(\{\s*\}|null|undefined)\)|except[^:]*:\s*pass\b/ }],
  ['reliability', 'an error that nobody will see', { re: /^\s*except\b[^:]*:\s*$/, next: /^\s*pass\b/ }],
  ['reliability', 'calls a service without a time limit', { re: CALL, file: /timeout|AbortSignal|AbortController|\bsignal\b/i }],
]

export function profile(repo, { c = config() } = {}) {
  const readable = repo.paths.filter((p) => !isPrivate(p, c) && !matches(p, KIT))
  const product = readable.filter((p) => (SOURCE.test(p) || /\.(html|css|scss|sql|prisma)$/.test(p)) && isCode(p, c) && !isTest(p, c) && !/(^|\/)(vendor|node_modules|third_party|generated)\/|\.min\./.test(p) && !matches(p, c.hygiene.ignore)).map((p) => [p, repo.text(p)]).filter(([, t]) => t.length < 300_000).map(([p, t]) => [p, withoutPatterns(p, t)])
  const beside = /(^|\/)(scripts?|tools|examples?|docs)\//
  const traits = {}
  for (const [name, { path, text }] of Object.entries(TRAITS)) {
    const hits = product.filter(([p, t]) => !beside.test(p) && (path?.test(p) || text?.test(t))).map(([p]) => p)
    if (hits.length) traits[name] = hits
  }
  let pkg = {}
  try { pkg = JSON.parse(repo.text('package.json') || '{}') } catch { /* not ours to repair */ }
  if (pkg.bin) traits.cli = [...new Set([...Object.values(typeof pkg.bin === 'string' ? { x: pkg.bin } : pkg.bin).map((p) => p.replace(/^\.\//, '')), ...(traits.cli ?? [])])]
  // Frontend code that reads process.argv in one build file is no command line tool.
  else if (traits.cli && (traits.ui || traits.server) && traits.cli.length < 3) delete traits.cli
  const docs = readable.filter((p) => isLivingDoc(p, c) && !matches(p, KIT))
  const readme = docs.find((p) => /^readme\.md$/i.test(p)) ?? docs.find((p) => !/(^|\/)(CLAUDE|AGENTS)\.md$/.test(p))
  const said = readme ? repo.text(readme).replace(/^#{1,6} .*$/gm, '\n').split(/\n\s*\n/).map((s) => s.trim()).find((s) => /^[\p{L}*_]/u.test(s) && s.length > 40)?.replace(/\s+/g, ' ').slice(0, 400) : null
  const purpose = [pkg.description, said].filter(Boolean).join(' / ') || null
  // Files near the top speak for the project; a roadmap deep inside belongs to an example.
  const depth = (x) => x.split('/').length
  return { product, docs, traits, readme, purpose, goals: c.discovery.goals, aims: docs.filter((p) => /(roadmap|vision|product|goals?|strategy|requirements)[^/]*\.md$/i.test(p) && depth(p) <= 3).sort((a, b) => depth(a) - depth(b)), tests: repo.paths.filter((p) => isTest(p, c) && SOURCE.test(p)).length }
}

/** Resources whose routes create something that can never be changed or removed. */
function halfDone(p) {
  const verbs = new Map()
  for (const [path, text] of p.product) for (const m of text.matchAll(/\.(get|post|put|patch|delete)\(\s*['"`](\/[^'"`]*)['"`]/g)) {
    const name = m[2].split('/').filter((s) => s && !/^(api|v\d+|[:{$<].*)$/.test(s))[0]
    if (!name) continue
    const x = verbs.get(name) ?? verbs.set(name, { verbs: new Set(), path }).get(name)
    x.verbs.add(m[1])
  }
  return [...verbs].filter(([, x]) => x.verbs.has('post') && !['put', 'patch', 'delete'].some((v) => x.verbs.has(v))).map(([name, x]) => `${x.path}: "${name}" has ${[...x.verbs].join(', ')} and nothing to change or remove it`)
}
/** Pages by their place in the folders whose address stands in no other file. */
function unreached(p) {
  const pages = p.product.flatMap(([path]) => { const m = /(?:^|\/)(?:app|pages|routes)\/(.*?)(?:\/(?:page|index|\+page))?\.(?:tsx|jsx|vue|svelte|astro|html)$/.exec(path); if (!m || /(^|\/)(_|\+?layout|error|loading|not-found|\d{3}$)|\/api\/|\[/.test(m[1])) return []; const route = m[1].split('/').filter((s) => !/^\(.*\)$/.test(s)).join('/'); return route && !/^(index|page|home)$/.test(route) ? [[path, route]] : [] })
  return pages.filter(([path, route]) => !p.product.some(([q, t]) => q !== path && (t.includes(`/${route}`) || t.includes(`'${route}'`) || t.includes(`"${route}"`)))).map(([path, route]) => `${path} (/${route})`).slice(0, 8)
}
export function leads(repo, p, { q, findings = [] }) {
  const out = Object.fromEntries(Object.keys(SIDES).map((s) => [s, new Map()]))
  const add = (side, name, where) => { const at = out[side]; if (!at.has(name)) at.set(name, []); at.get(name).push(where) }
  for (const [side, name, rule] of LEADS) for (const [path, text] of rule.docs ? p.docs.map((d) => [d, repo.text(d)]) : p.product) {
    if ((rule.on && !rule.on.test(path)) || !rule.re.test(text) && !/\^/.test(rule.re.source) || rule.file?.test(text)) continue
    const lines = text.split('\n')
    for (const [i, l] of lines.entries()) {
      if (l.length > 500 || !rule.re.test(l) || /^\s*(\/\/|#|\*)/.test(l)) continue
      const near = lines.slice(i, i + 5).join(' ')
      if (rule.unless?.test(near) || (rule.then && !rule.then.test(near)) || (rule.next && !rule.next.test(lines[i + 1] ?? ''))) continue
      add(side, name, `${path}:${i + 1}`)
      // One place per file is enough to open it.
      break
    }
  }
  const surfaces = p.product.map(([f]) => f).filter((f) => /(^|\/)(pages|routes|routers|controllers|commands|views|screens)\/|(^|\/)(page|route)\.\w+$/.test(f))
  if (surfaces.length) out.product.set('what users can reach', surfaces)
  for (const x of unreached(p)) add('product', 'exists, and no other file leads there', x)
  for (const x of halfDone(p)) add('product', 'can be created only', x)
  for (const [path, text] of p.product) for (const m of text.matchAll(/\bCREATE TABLE (?:IF NOT EXISTS )?["`]?(\w+)|^model (\w+) \{|^class (\w+)\((?:Base|db\.Model|models\.Model)\)/gim)) add('innovation', 'is stored', `${m[1] ?? m[2] ?? m[3]} (${path})`)
  for (const x of q.coupled.filter((p) => p.hidden).slice(0, 4)) add('architecture', 'change together although far apart', `${x.a} + ${x.b} (${x.together} times)`)
  for (const x of q.hot.filter((y) => y.repairs >= 3).sort((a, b) => b.repairs - a.repairs).slice(0, 3)) add('reliability', 'repaired most: is there one cause behind it?', `${x.path} (${x.repairs} repairs)`)
  for (const x of q.hot.slice(0, 4)) add('architecture', 'changes most', `${x.path} (${x.changes} changes, ${x.repairs} repairs)`)
  for (const x of q.hot.slice(0, 15).filter((y) => !y.tests.length).slice(0, 4)) add('reliability', 'changes often and no test names it', x.path)
  for (const f of findings) {
    if (f.kind === 'large file') add('architecture', 'large', `${f.path} (${f.evidence})`)
    if (['duplicate', 'unused file', 'unused dependency', 'only tests use it'].includes(f.kind)) add('simplification', f.kind, `${f.path}:${f.line} ${f.what}`)
  }
  return out
}

/**
 * The sides worth a look now. A side is chosen for a reason in the project; one that was looked at lately
 * waits until something has changed, so that repeated runs do not keep finding the same.
 */
export function select({ p, q, findings = [], looked = {}, trust = () => 1, changed = () => Infinity, c = config() }) {
  for (const name of [...c.discovery.always, ...c.discovery.never]) if (!SIDES[name]) throw new Error(`discovery: no perspective "${name}"; there are ${Object.keys(SIDES).join(', ')}`)
  const t = p.traits
  // One page in a large project is no interface.
  const face = t.ui && (t.ui.length >= 10 || t.ui.length >= p.product.length * 0.1)
  const repairs = q.commits ? q.repairs / q.commits : 0
  const untested = q.hot.slice(0, 10).filter((x) => !x.tests.length).length
  const clutter = findings.filter((f) => ['duplicate', 'unused file', 'unused definition', 'unused dependency', 'large file'].includes(f.kind)).length
  const why = Object.fromEntries(Object.keys(SIDES).map((s) => [s, []]))
  const because = (side, yes, weight, reason) => { if (yes) why[side].push([weight, reason]) }
  because('product', true, 2, 'every product has gaps that no check reports')
  because('product', p.aims.length || p.goals.length, 1, 'its aims are written down')
  because('product', face || t.server, 0.5, 'people work with it')
  because('experience', face, 3, `${t.ui?.length} interface files`)
  because('experience', t.cli && !face, 1.8, 'it is used from a command line')
  because('innovation', true, 1, 'what could it be?')
  because('innovation', t.data, 0.8, 'it stores data that could be used for more')
  because('innovation', (t.ui || t.cli || t.server) && repairs < 0.35, 0.6, 'it is stable enough to grow')
  because('architecture', p.product.length > 80, 1, `${p.product.length} product files`)
  const n = q.coupled.filter((x) => x.hidden).length
  because('architecture', n > 0, Math.min(1.5, 0.5 + n * 0.25), `${n} pairs of distant files change together, and neither loads the other`)
  because('performance', t.data && (t.server || face), 1.5, 'people wait for its data')
  because('performance', face && p.product.length > 80, 0.5, 'a large interface has to be loaded')
  because('reliability', t.data || t.outside, 1.2, t.data ? 'it keeps data' : 'it depends on other services')
  because('reliability', repairs > 0.25, 1.2, `${Math.round(repairs * 100)}% of the commits are repairs`)
  because('reliability', untested > 2, 0.8, `${untested} of the ten busiest files have no test`)
  because('simplification', clutter > 0, Math.min(2.5, 0.8 + clutter * 0.12), `${clutter} signs of dead or doubled code`)
  because('simplification', p.product.length > 150, 0.5, 'it has grown large')
  return Object.entries(why).filter(([side]) => !c.discovery.never.includes(side)).map(([side, reasons]) => {
    const last = looked[side]
    const rested = !last || daysSince(last.at) > 45 || changed(last.commit) >= 15
    const weight = reasons.reduce((n, [w]) => n + w, 0) * trust(side) * (rested ? 1 : 0.25)
    const always = c.discovery.always.includes(side)
    return { side, weight: always ? weight + 100 : weight, because: [...(always ? ['the owner always wants it'] : []), ...reasons.map(([, r]) => r), ...(last ? [`last looked at ${last.at.slice(0, 10)}${rested ? '' : ', little has changed since'}`] : [])] }
  }).filter((x) => x.weight > 0).sort((a, b) => b.weight - a.weight)
}
/** Commits since a side was looked at; a commit that is gone counts as a lot of change. */
export const commitsSince = (commit) => { const n = git(['rev-list', '--count', `${commit}..HEAD`], { allowFail: true }).trim(); return n === '' ? Infinity : Number(n) }
