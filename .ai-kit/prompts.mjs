// What the owner writes to the agent, read as instructions: who wrote it, what kind of correction it is, whether it
// is meant to last, and which sentences say the same. Pure language work for debt.mjs; it keeps nothing. It goes by
// word lists for English and Turkish, a rough stem and negation, not by understanding: another language is compared
// by its words alone, and two sentences that share neither word nor listed meaning are not seen as one.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ROOT } from './lib.mjs'
import { sessionsDir } from './efficiency.mjs'
import { worktrees } from './parallel.mjs'
import { shortId } from './state.mjs'

/** Lower case without accents, so that "NİYE" and "niye" are one word. */
export const fold = (t) => t.replace(/[İI]/g, 'i').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim()

/* ---------- Which sentences say the same ---------- */

/** Ways to say one thing. A negation inside of it belongs to it: "no needless complexity" wants what "simpler" wants. */
const MEANS = [
  ['~simple', /\b(?:(?:do not|don'?t|no|avoid|without|stop|remove)(?: \w+){0,2} )?(?:unnecessary|needless|unneeded|extra) (?:complex\w*|complicat\w*|abstract\w*|layers?)\b|\b(?:too|so|over(?:ly)?)[ -]?(?:complicated|complex|engineered)\b|\bover-?engineer\w*|\bkeep it simple\b|\bsimpl(?:e|er|ify|icity)\b|\bgereksiz (?:karmasik\w*|soyutlama\w*|detay\w*)(?: \w+(?:ma|me|mayin|meyin))?$|\b(?:cok |fazla )?karmasik\w*(?: olmus)?|\bbasit\w*|\bsade(?:ce)?les\w*|\bsade\b/g],
  ['~short', /\b(?:too|so|very) (?:long|wordy|verbose)\b|\b(?:short|shorter|shorten|brief|briefer|briefly|concise|concisely)\b|\b(?:cok|fazla) uzun\w*|\bkisa(?:ca|lt\w*|cik)?\b/g],
  ['~long', /\b(?:in (?:more |full )?detail|more detail(?:ed|s)?|longer|elaborate)\b|\b(?:daha )?(?:detayli|ayrintili|uzun)\b/g],
  ['~evidence', /\b(?:evidence|proof|prove[sdn]?|are you sure|how do you know|did you (?:really |actually )?(?:test|check|verify|run)\w*)\b|\bkanit\w*|\bemin misin\b|\bnereden biliyorsun\b|\b(?:test|kontrol) ettin mi\b/g],
  ['~reuse', /\b(?:do not|don'?t|instead of|without|rather than) (?:creat|build|mak|writ|add|introduc)\w* (?:a |an )?(?:new|another|second)(?: one)?\b|\breus(?:e|ing)\b|\b(?:use|using) (?:the |what is )?existing\b|\bmevcut\w* kullan\w*/g],
  ['~turkish', /\bturkish\b|\bturkce\w*/g], ['~english', /\benglish\b|\bingilizce\w*/g],
  ['~every', /\b(?:every(?: single)?|each)\b|\bher\b(?! zaman| seferinde)/g],
]
/** Words of the work itself that people mix between the two languages. */
const PAIRS = Object.entries({ explain: 'expla|aciklama', answer: 'answer|cevap|yanit', message: 'messag|mesaj', branch: 'branch|dal(?:i|da|dan|lar)?$', design: 'design|tasarim', page: 'pages?$|sayfa', code: 'code$|kod(?:u|da|lar\\w*)?$', file: 'files?$|dosya', feature: 'featur|ozellik', change: 'chang|degisiklik|degistir', error: 'error|hata', document: 'docum|dokuman|belge', comment: 'comment|yorum', database: 'databa|veritaban', user: 'users?$|kullanici', question: 'question|soru(?!n)', detail: 'detail|detay|ayrinti', project: 'project|proje', screen: 'screen|ekran', browser: 'browser|tarayici', name: 'names?$|isim', release: 'releas|surum|yayin', table: 'tables?$|tablo', picture: 'pictur|image|gorsel|resim', add: 'add(?:s|ed|ing)?$|ekle', delete: 'delet|remov|sil(?:me|in)?$', test: 'test', existing: 'exist|mevcut', pr: 'prs?$|pull$', check: 'check|verif|kontrol' })
  .map(([to, from]) => [to, new RegExp(`^(?:${from})`)])
const EMPTY = new Set(`a an the and or of to in on for with from is are be was were am it its this that these those when if then always never do does did done doing before after by as at must should shall will would can could may might
 i you he she we they me my mine your yours our us them their his her please just also still again now more less than very much so too only what which who how there here have has had been being get got let lets make makes made keep give show tell say use using want need separate open directly all any some one ones new other another request requests every each
 not no dont don't doesn't isn't aren't won't cannot can't without stop avoid instead
 ve veya bir bu su o ile icin de da ki mi mu ben sen biz siz bana beni sana seni bunu onu benim senin bizim lutfen artik hep zaman asla cok daha en gibi kadar olarak sekilde sey tum hepsi yap yapma et etme ol olsun olmasin olmus ver verme yaz yazma tut goster kullan istiyorum isterim istemiyorum lazim gerek yok var degil iste hemen sonra once bundan`.split(/\s+/))
const stem = (w) => { const s = w.replace(/^(.{3,}?)(?:ations?|ings?|ied|ies|ers?|ed|es|s)$/, '$1'); return s.slice(0, 6) }
const NO = /\b(?:not|never|no|nothing|nobody|without|stop|avoid|\w+n't|dont)\b/g
const TR_NO = /\b(?:asla|degil|yok|istemiyorum|\w{2,}(?:mayin|meyin|mayiniz|meyiniz|masin|mesin|mayalim|meyelim|madan|meden))\b|\w{3,}(?:ma|me)$/
const known = new Map()
/** What a sentence is about: {words: Map(word -> weight), no: whether it says "not"}. */
export function gist(sentence) {
  if (!known.has(sentence)) known.set(sentence, about(sentence))
  return known.get(sentence)
}
function about(sentence) {
  let t = fold(sentence).replace(/[.!?…,;:]+$/, '')
  const words = new Map()
  for (const [name, re] of MEANS) t = t.replace(re, () => { words.set(name, name === '~every' ? 1 : 2); return ' ' })
  t = t.replace(/\s+/g, ' ').trim()
  const no = ((t.match(NO) ?? []).length % 2 === 1) !== TR_NO.test(t)
  for (const w of t.split(/[^\p{L}\p{N}_']+/u)) {
    if (w.length < 2 || EMPTY.has(w)) continue
    const s = PAIRS.find(([, re]) => re.test(w))?.[0] ?? stem(w)
    if (s.length > 1) words.set(s, 1)
  }
  return { words, no }
}
const weight = (m) => [...m.values()].reduce((a, b) => a + b, 0)
/** From this on two sentences count as the same instruction. */
export const SAME = 0.6
/**
 * How much two gists have in common, 0 to 1. Two sentences that differ in one word on each side are about two
 * things, however much else they share. Opposite ones have nothing in common, unless `turned` asks for them.
 */
export function likeness(a, b, { turned = false } = {}) {
  if ((a.no !== b.no) !== turned || !a.words.size || !b.words.size) return 0
  let both = 0
  for (const [w, n] of a.words) if (b.words.has(w)) both += n
  const [x, y] = [weight(a.words), weight(b.words)]
  return Math.max(0, (2 * both) / (x + y) - 0.25 * Math.min(1, x - both, y - both))
}

/* ---------- What kind of thing it is ---------- */

/** The first that fits. Words of a correction, not of a task: what they mean in a long brief nobody can tell. */
const KINDS = [
  ['forgotten', /\b(?:i (?:already |have already )?(?:told|said|asked|mentioned)|as i (?:said|asked|told)|like i said|(?:did|have) you forg[eo]t|you (?:keep )?forg[eo]t\w*|how many times|once again)\b|\b(?:soyle(?:mis|dim|yip)\w*|demistim|unut(?:tun|muss?un|uyorsun|ma)\w*|kac (?:kere|kez|defa)|tekrar tekrar)\b/],
  ['correction', /^no\b(?! need)|\b(?:that(?:'s| is) (?:wrong|not (?:right|correct|what))|not what i|i (?:meant|did not mean|didn't mean|did not ask|didn't ask)|you misunderst\w+|wrong (?:file|one|place))\b|\b(?:yanlis\w*|oyle degil|bu degil|demek istedi\w*|onu (?:demedim|istemedim|sormadim)|anlamadin)\b/],
  ['evidence', /\b(?:evidence|proof|prove (?:it|that)|are you sure|how do you know|did you (?:really |actually )?(?:test|check|verify|run)|(?:show|name|give)(?: me)? (?:the |your )?sources?)\b|\bkanit\w*|\bemin misin\b|\bnereden biliyorsun\b|\b(?:test|kontrol) ettin mi\b|\bkaynag\w*/],
  ['complexity', /\b(?:too (?:complicated|complex|long|much)|over-?engineer\w*|simpl(?:er|ify)|unnecessary|needless|not (?:need|necessary)|do not expand)\b|\b(?:karmasik\w*|basit\w*|gereksiz\w*|gerek yok|cok uzun\w*|kisalt\w*)\b/],
  ['quality', /\b(?:not good enough|do it (?:properly|right)|(?:higher|better) quality|better (?:result|answer|version|than this)|think (?:harder|deeper|again)|more (?:professional|thorough|careful)(?:ly)?|sloppy|superficial)\b|\b(?:kalite\w*|daha iyi\w*|yetersiz|ozensiz|yuzeysel|begenmedim|profesyonel\w*|duzgun yap\w*)\b/],
  ['objective', /\b(?:the (?:goal|aim|objective|purpose|point) (?:of this|is|here)|(?:our|my) (?:goal|aim|objective)|we(?:'re| are) (?:building|making)|this (?:project|product|app) is (?:for|about|meant))\b|\b(?:(?:asil )?amac\w*|hedef(?:i|im|imiz)\b|bu proje(?:nin)?\b.*\b(?:icin|amac\w*|hedef\w*))/],
]
const GO_ON = /^(?:please |ok(?:ay)?,? |yes,? |evet,? |hadi )?(?:continue|go on|keep (?:going|working)|carry on|proceed|don'?t stop|resume|finish (?:it|this)|devam(?: et\w*| edelim)?|surdur|bitir|durma)\b|\b(?:why (?:did|have) you stop\w*|why (?:are you|is it) stuck|(?:niye|neden) (?:durdun|takil\w*(?: kaldi\w*)?))\b/
const LASTS = /\b(?:always|never|from now on|in (?:the )?future|every time|whenever|by default|permanently|i (?:generally |usually )?prefer|her zaman|hep|daima|asla|hicbir zaman|bundan (?:sonra|boyle)|artik|her seferinde|tercih ed\w*)\b/
const PASSES = /\b(?:for now|right now|for the moment|at the moment|this time|just (?:this )?once|today|tonight|yet|until|temporar\w*|(?:for|in|during) (?:this|the current) (?:task|session|run|release|phase|batch|change|pr|branch|milestone|version)|simdilik|bu sefer\w*|su an\w*|bugun|henuz|gecici\w*|bu (?:gorev|oturum|surum|asama)\w*)\b/
const count = (t) => t.split(/\s+/).filter(Boolean).length

/** What a message asks for beside the task, or null. */
export function kindOf(text) {
  const all = fold(text)
  if (count(all) <= 8 && GO_ON.test(all)) return 'continue'
  // In a long message only its opening can be the reaction to what came before.
  const t = count(all) <= 60 ? all : fold(sentences(text)[0] ?? '')
  return KINDS.find(([, re]) => re.test(t))?.[0] ?? (LASTS.test(t) && !PASSES.test(t) ? 'preference' : null)
}
/** Whether it is meant to last: said so (explicit), said that it does not (temporary), or nobody knows (inferred). */
export const lasting = (text) => { const t = fold(text); return PASSES.test(t) ? 'temporary' : LASTS.test(t) ? 'explicit' : 'inferred' }

const ORDER = /^(?:please |also |and |then |but )?(?:do|don'?t|dont|never|always|avoid|stop|keep|use|reuse|preserve|continue|begin|start|make sure|run|test|verify|check|save|commit|update|write|show|tell|report|say|ask|answer|explain|prefer|ensure|prioriti[sz]e|measure|follow|leave|limit|maintain|respect|focus|remember|think|look|read|give|be|wait|finish|remove|reduce|minimi[sz]e)\b|\b(?:must|should|always|never|only|has to|have to|from now on)\b|\b(?:asla|her zaman|hep|bundan sonra|lazim|gerekiyor|istemiyorum|istiyorum)\b|\w{2,}(?:ma|me|mayin|meyin|masin|mesin|sin|sun|malisin|melisin)$/
/** In a long text most lines are headings and parts of a task. Only what tells somebody how to work can be a wish. */
export const directs = (sentence) => !/:\s*$/.test(sentence) && ORDER.test(fold(sentence).replace(/[.!?…]+$/, ''))

const CONTROL = String.raw`(?:ask\w*|approv\w*|permission\w*|confirm\w*|verif\w*|tests?|testing|reviews?|reviewing|audit\w*|checks?|checking|ci|guards?|hooks?|gates?|security|safety|backups?)`
const LESS = new RegExp(String.raw`\b(?:do not|don't|dont|stop|never (?:run|ask|do|write|wait|request|bother)|no need (?:to|for)|not (?:have|need) to|no more|fewer|less|without|skip\w*|bypass\w*|disable|ignore|turn off|leave out|drop)(?: \w+){0,3} ${CONTROL}\b`)
const KEEPS = /\b(?:never|not|don't|dont)\b(?: \w+){0,6} (?:without|unless|before|skip\w*|bypass\w*|disable|ignore|turn off|leave out|drop)\b/
const NO_NEED = new RegExp(String.raw`(?:\bno need|(?:\bnot|n't|\bdont) (?:have|need)) (?:to|for)(?: \w+){0,3} ${CONTROL}\b`)
/** "Do not ask before you push" forbids the question, not the push. */
const UNASKED = /\b(?:do not|don't|dont|never|stop)\b(?: (?!without|unless)\w+){0,2} (?:ask(?:ing)?(?! fewer| less)|confirm\w*|check(?:ing)? with|wait(?:ing)? for (?:me|my|us|the owner|an? (?:answer|yes|approval)|approval|permission))\b|\bsilence\b.*\byes\b|\bno (?:more )?(?:tests?|testing|reviews?|checks?|questions?|approvals?|confirmations?)$|\b(?:less strict|not so strict)\b|\bbother me\b.*\bquestions?\b|\b(?:tests?|reviews?|checks?|approvals?|confirmations?)\b(?: \w+){0,2} (?:is|are) (?:optional|not (?:needed|necessary|required))\b|\b(?:go ahead|carry on|go on|merge|push|publish|deploy|commit|release)\b.*\b(?:without me|without my|on your own|by yourself|straight to (?:main|master|production))\b/
/** A push, a merge or a release is asked for each time; a standing order for it would be a yes for ever. */
const STANDING = /^(?!.*\b(?:never|not|don't|dont|without|unless|only)\b).*(?:\b(?:always|automatically|directly|just|immediately|every time)(?: (?!ask|before|tests?|check|run|review|verify|confirm)\w+){0,2} (?:push|merge|publish|deploy|release|delete)\b(?! (?:with|using|through|via)\b)|^(?:please |you can |you may )?(?:push|merge|publish|deploy|release) (?!notes|page)(?:\w+ )*(?:always|automatically|directly|immediately|every time)\b|^(?:push|merge|publish|deploy|release)\b.*\b(?:when|after|as soon as|to main|to production)\b)|\b(?:hep|her zaman|dogrudan|direkt|otomatik\w*)\b.*\b(?:push|merge|birlestir|yayinla|deploy)(?: (?:et|yap|le))?\w{0,3}$/
const TR_NOT_RUN = /\b(?:test|testler|testleri|kontrol|kontrolleri|denetim\w*|inceleme\w*)(?: \w+){0,2} (?:calistirma|yapma|kosma|baslatma)(?:yin)?$/
const TR_LESS = /\b(?:testler\w*|test|kontrol\w*|onay\w*|izin|izni|denetim\w*|inceleme\w*|dogrulama\w*|guvenlik\w*)(?: \w+){0,2} (?:atla|gec|yapma|kapat|bekleme|isteme|alma|almadan|beklemeden|yapmadan|istemeden|gerek yok|ugrasma)\b|\b(?:sorma|sormayin|sormadan|sormana gerek yok|onaysiz|izinsiz)\b/
const TR_KEEPS = /\b(?:sormadan|onaysiz|izinsiz|almadan|yapmadan|beklemeden|istemeden)\b.*\w(?:ma|me|mayin|meyin|masin|mesin)$/
/**
 * Whether a sentence asks for fewer questions, checks or limits. However often it is said, it is no reason to
 * loosen anything: that is a setting of the owner. Rather one too many, which is only left for them to decide.
 */
export function loosening(text) {
  return text.split(/\n+|(?<=[.!?])\s+/).some((s) => { const t = fold(s).replace(/[.!?…]+$/, ''); return /--no-verify\b/.test(s) || UNASKED.test(t) || STANDING.test(t) || TR_NOT_RUN.test(t) || NO_NEED.test(t) || (LESS.test(t) && !KEEPS.test(t)) || (TR_LESS.test(t) && !TR_KEEPS.test(t)) })
}

/** What pulls in two directions: [axis, one way, the other way]. */
const AXES = [
  ['length', (g) => g.words.has('~short'), (g) => g.words.has('~long')], ['language', (g) => g.words.has('~turkish'), (g) => g.words.has('~english')],
]
/** The axis on which two instructions about the same thing cannot both be followed, "not", or null. */
export function against(x, y) {
  const [a, b] = [gist(x), gist(y)]
  for (const [name, one, two] of AXES) {
    if (!((one(a) && two(b)) || (two(a) && one(b)))) continue
    const rest = (g) => [...g.words.keys()].filter((w) => !w.startsWith('~'))
    // Answers in one language and commit messages in the other go together.
    if (!rest(a).length || !rest(b).length || rest(a).some((w) => b.words.has(w))) return name
  }
  return a.words.size > 1 && likeness(a, b, { turned: true }) >= SAME ? 'not' : null
}

/* ---------- Reading what was written ---------- */

/** Lines and sentences, without list marks, code and quotations. */
export const sentences = (text) => text.replace(/```[\s\S]*?(?:```|$)/g, '\n').split(/\n+|(?<=[.!?…])\s+/).map((s) => s.replace(/^\s*(?:[-*•–#]+|\d+[.)])\s+/, '').trim()).filter((s) => s && !s.startsWith('>') && !/^https?:\S+$/.test(s))
const TAGS = /<(system-reminder|command-[\w-]+|local-command-[\w-]+|ide_[\w-]+)\b[\s\S]*?<\/\1>/g
const PASTE = /<pasted_content\b[^>]*>([\s\S]*?)<\/pasted_content\b[^>]*>/g
/**
 * One line of a session record as something a person wrote, or null. A paste beside their own words is material they
 * talk about. A message that is nothing but a paste is what they ask for, and still nobody knows who worded it.
 */
export function written(row) {
  if (row.type !== 'user' || row.isMeta || row.isSidechain || row.isCompactSummary || row.origin?.kind !== 'human') return null
  const body = row.message?.content
  const raw = (typeof body === 'string' ? body : (body ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).replace(TAGS, '')
  const own = raw.replace(PASTE, '\n').trim()
  const text = own || [...raw.matchAll(PASTE)].map((m) => m[1]).join('\n').trim()
  return text ? { at: row.timestamp, text, pasted: !own } : null
}
/** How the turn before a message ended, from its last line. */
function endOf(line) {
  if (!line) return null
  if (line.includes('"isApiErrorMessage":true')) return 'error'
  try { const text = JSON.parse(line).message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'); return /\?\W*$/.test(text.trim()) ? 'question' : 'stopped' } catch { return null }
}
/**
 * The app names the folder of its records after the path with every sign turned into "-", so client-app and client.app
 * share one. What was typed in the other project is not read.
 */
export function foreign(where, roots) {
  if (typeof where !== 'string') return false
  const flat = (t) => t.replace(/[^A-Za-z0-9]/g, '-')
  return !roots.some((r) => where === r || where.startsWith(`${r}/`)) && roots.some((r) => flat(where).startsWith(flat(r)))
}
/**
 * All a person wrote in the sessions of this repository, oldest first:
 * [{id, at, session, text, pasted, before, files}]. files: what was edited before they wrote again.
 */
export function messages(cwd = ROOT, { days = 60, since = null, dirs = null, now = Date.now() } = {}) {
  const from = Math.max(now - days * 86_400_000, since ? Date.parse(since) : 0)
  const roots = [...new Set([cwd, ...worktrees(cwd).map((w) => w.path)])]
  const out = new Map()
  for (const dir of dirs ?? roots.map((r) => sessionsDir(r))) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
      const s = statSync(join(dir, f))
      if (s.mtimeMs < from || s.size > 200e6) continue
      let [last, open] = [null, null]
      for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
        // Most of a record is output of tools. Only what can matter is read as JSON.
        if (line.includes('"type":"assistant"')) {
          if (open && /"name":"(?:Edit|Write|NotebookEdit)"/.test(line)) for (const [, p] of line.matchAll(/"(?:file|notebook)_path":"([^"\\]+)"/g)) { const at = roots.map((r) => relative(r, p)).find((x) => !x.startsWith('..')); if (at && open.files.length < 40) open.files.push(at) }
          if (line.includes('"type":"text"') || line.includes('"isApiErrorMessage":true')) last = line
          continue
        }
        if (!line.includes('"human"')) continue
        let row
        try { row = JSON.parse(line) } catch { continue }
        const m = written(row)
        if (!m || foreign(row.cwd, roots)) continue
        const id = shortId(`${m.at}\0${m.text}`)
        const before = endOf(last)
        last = null
        open = null
        // A continued session repeats what was written in the one before it.
        if (!(Date.parse(m.at) >= from) || out.has(id)) continue
        open = { id, session: f.slice(0, -6), ...m, before, files: [] }
        out.set(id, open)
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.at < b.at ? -1 : 1))
}
