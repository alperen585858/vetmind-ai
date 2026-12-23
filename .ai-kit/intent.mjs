#!/usr/bin/env node
// What a short sentence of the owner is about, as far as records can tell: which piece of work "it" can mean, what they
// have said before, which of the existing ways fits, and what they did not say yes to. The session understands the
// language and knows the conversation; this knows the records. It plans nothing and permits nothing.
//   node .ai-kit/intent.mjs "<the owner's words>"      or "-" to read them from the input
//   node .ai-kit/intent.mjs was <id> right|partly|wrong [--meant <act>]     what came of it, in the owner's judgement
//   node .ai-kit/intent.mjs measure [--days 30] [--json]     words needed per finished piece of work, questions, mistakes
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { backlog, stateOf } from './backlog.mjs'
import { reading } from './context.mjs'
import { sessionsDir } from './efficiency.mjs'
import { standing } from './flow.mjs'
import { redact } from './integrity.mjs'
import { present } from './kit.mjs'
import { ROOT, config, git, isMain } from './lib.mjs'
import { lessons, over, relevant, wordsOf } from './memory.mjs'
import { cli, currentBranch, daysSince, learningDir, load, log, options, readLog, shortId, slug } from './state.mjs'
import { foreign } from './prompts.mjs'
import { minutesIn } from './time.mjs'

/** Turkish is often typed without its own letters, so both sides are compared without them. Letter for letter: places in the text stay the same. */
const PLAIN = { ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' }
const plain = (t) => t.replace(/[ıİşŞğĞüÜöÖçÇ]/g, (x) => PLAIN[x])
/** Whole words in any alphabet; \b of JavaScript knows only English letters. */
const W = (source) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${plain(source)})(?![\\p{L}\\p{N}])`, 'iu')
const POLITE = '(?:\\s+m[iıuü]s[iıuü]n(?:[iıuü]z)?)?'
/** The verb that gives an order: first in English, last in Turkish. It says more than any word around it. */
const first = (source) => new RegExp(`^(?:${plain(source)})(?![\\p{L}\\p{N}])`, 'iu')
const last = (source) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${plain(source)})${plain(POLITE)}$`, 'iu')
const ORDERS = [
  ['hold', first('stop|wait|not now|leave it|later|cancel (?:it|that|this)|never ?mind|hold on'), last('dur(?:un|sun)?|bekle\\p{L}*|kalsın|vazgeç\\p{L}*|boş ?ver\\p{L}*|iptal(?: et\\p{L}*)?|sonra yap\\p{L}*')],
  ['remember', first('never|always|remember|from now on|ask me less'), W('from now on|bundan sonra|bundan böyle|her zaman|asla|(?:daha )?az soru sor\\p{L}*|(?:hatırla|unutma)')],
  ['undo', first('undo|revert|roll back|take (?:it|that|this) back'), last('geri al\\p{L}*')],
  ['continue', first('continue|go on|carry on|keep (?:going|on)|resume|proceed'), W('devam(?: et\\p{L}*| edelim)?|kald[ıi]ğ[ıi]\\p{L}* yerden')],
  ['finish', first('finish|commit|make (?:it|this|that) public|wrap up|complete|merge|deploy|publish|release|ship|push|open (?:a |the )?(?:pull request|pr)|go live'), last('bitir\\p{L}*|commit(?:le| at| et)\\p{L}*|herkese aç\\p{L}*(?: (?:yap|gönder|paylaş)\\p{L}*)?|main\'?e at\\p{L}*|tamamla\\p{L}*|birleştir\\p{L}*|yayınla\\p{L}*|yayına al\\p{L}*|gönder\\p{L}*')],
  ['remove', first('delete|remove|drop|wipe'), last('sil(?:in|elim)?|kaldır(?:ın|alım)?')],
  ['plan', first('plan|make a plan|roadmap'), last('planla\\p{L}*|plan yap\\p{L}*')],
  ['simplify', first('simplify|clean ?up|tidy|refactor'), last('sadeleştir\\p{L}*|basitleştir\\p{L}*|temizle\\p{L}*')],
  ['look', first('redesign|restyle|beautify'), last('güzelleştir\\p{L}*')],
  ['faster', first('speed up|optimi[sz]e'), last('hızlandır\\p{L}*')],
  ['build', first('add|create|build|implement|introduce|let|allow|support|write'), last('ekle\\p{L}*|oluştur\\p{L}*|yaz(?:ın|alım)?')],
  ['bug', first('fix|repair'), last('düzelt\\p{L}*|onar\\p{L}*')],
]
/** What is described when nobody gives an order. The first that fits. */
const SIGNS = [
  ['run', W('(?:another|a shorter|a longer|a new) (?:run|round)|tur(?:u)? (?:daha )?(?:yap|at)\\p{L}*')],
  ['status', W("where (?:are|were) we|status|what(?:'s| is) (?:left|open|done|missing to finish)|how far|stuck|what are you (?:doing|working on|looking at)|takıl\\p{L}*|ne(?:yi)? \\p{L}+[iıuü]yorsun\\p{L}*|ne durum\\p{L}*|bitti m[iı]|is it (?:done|finished|ready)|hangi aşama\\p{L}*|n(?:e|eler) kaldı|nerede kaldı\\p{L}*")],
  ['discover', W("what (?:should|could|can|shall) (?:we|i|you) (?:do|improve|build|work)|what(?:'s| is)? next|any ideas|what(?:'s| is) missing|ne(?:yi|yin|ler|leri)? (?:geliştir|iyileştir|yap)\\p{L}*|ne(?:ler)? eksik|fikr\\p{L}* var|öner(?:in|ir misin)")],
  ['decide', W('should (?:we|i)|which (?:is|one|would be)|better,|hangisi|yoksa|m[iıuü],? .+ m[iıuü]')],
  ['remember', W('too complicated|too long,|keep (?:your|the) answers|çok karmaşık anlat\\p{L}*')],
  ['question', /^(?:how|why|what|where|when|who|explain|does|is|are)(?!\p{L})|(?<!\p{L})(?:nasil|neden|niye|nicin|ne ise|acikla|nerede|nedir|neyi)(?!\p{L})|\?$/iu],
  ['faster', W('fast(?:er)?|slow(?:er|ly)?|too long|speed|performance|yavaş\\p{L}*|hızlı')],
  ['bug', W("broken|bugs?|crash\\p{L}*|errors?|fail(?:s|ed|ing)?|does nothing|(?:does|do|is|are)(?:n't| not) work\\p{L}*|not working|wrong|çalışm\\p{L}*|hata\\p{L}*|bozu\\p{L}*|çök(?:tü|üyor|er|me)\\p{L}*|yanlış")],
  ['look', W('looks?|prettier|nicer|ugly|crowded|cramped|confusing|cut off|overflow\\p{L}*|layout|redesign|taş(?:ıyor|mış)|karışık|güzel\\p{L}*|görün\\p{L}*|tasarım\\p{L}*|çirkin')],
  ['simplify', W('simpler|simplif\\p{L}*|too complicated|sade\\p{L}*')],
]
const AGREE = /^(?:yes|yep|ok(?:ay)?|sure|agreed|go ahead|do it|evet|tamam|olur|onayliyorum|yap)(?:[\s,.!]+(?:please|do (?:it|that|so)|go ahead|yes|yap|oyle|olsun|lutfen|onu|bunu))*[.!]*$/iu
const BY_ITSELF = W('(?:by|on) your(?:self| own)|yourself|kendi(?:n| kendine| başına)|improve|work|geliştir\\p{L}*|iyileştir\\p{L}*|çalış\\p{L}*')
/** A yes or no in front of something else. What follows may be a wish of its own, or only name what was offered. */
const ANSWER = /^(yes|yep|ok(?:ay)?|sure|evet|tamam|olur|no|nope|hayir)(?!\p{L})[\s,.!:]*/iu
/** "Start the experiment": something that was offered. "Start adding" is an order of its own. */
const BEGIN = /^(?:start|begin|run)(?: (?:it|now|that|the \p{L}+(?: \p{L}+)?))?$|(?<!\p{L})(?:baslat|basla)\p{L}*$/iu
/** What needs the owner's own word, and what it is called. */
const HEAVY = {
  push: ["push|open (?:a |the )?(?:pull request|pr)", "push(?:la| et| yap)\\p{L}*"], merge: ["merge|commit (?:\\p{L}+ ){0,3}(?:in)?to (?:the )?main", "birleştir\\p{L}*|merge et\\p{L}*|main'?e (?:at|al|geçir)\\p{L}*"],
  publish: ["publish|deploy|release|ship|go live|make (?:it|this|that) public", "yayınla\\p{L}*|yayına al\\p{L}*|canlıya al\\p{L}*|herkese aç\\p{L}*(?: (?:yap|gönder|paylaş)\\p{L}*)?"], delete: ["delete|remove|wipe|drop", "sil(?!me)\\p{L}*|kaldır\\p{L}*"],
  send: ["send|mail", "gönder\\p{L}*"], pay: ["pay|buy|purchase", "satın al\\p{L}*|öde\\p{L}*"],
}
const anyOf = (name) => `${HEAVY[name].join('|')}${{ push: '|pull requests?|pr', publish: '|production' }[name] ?? ''}`
/** "Merge it" and "push to develop" hand something over; "merge the two lists" and "push notifications" speak of the product. */
/** "to main" is a place, "to the main menu" is a part of the product. */
const THERE = '(?=\\s*(?:$|[.,;!?]|(?:branch|and|then|when|if|once|after|now|please|today|again)(?!\\p{L})))'
const PLACE = `(?:to|into|in|on|onto)\\s+(?:the\\s+)?(?:main|master|develop|trunk|prod\\p{L}*|staging|origin|remote|github|npm|web|store|server|\\S+ branch)(?!\\p{L})${THERE}`
const TAIL = `(?=\\s*(?:$|[.,;!?]|(?:now|please|today|tonight|again|upstream|when|if|only if|once|after|for me|live|public|(?:and|then) (?:push|merge|publish|deploy|release|ship|close|delete|stop|tell|let me|show|report|continue|go on))(?!\\p{L})|${PLACE}))`
const REPO = `(?:the |my |our |your |this |that |these |those |all )?(?:\\p{L}+ )?(?:branch|pr|pull request|changes?|commits?|work|batch)${TAIL}`
const MARK = '(?:(?:v|version )?\\d[\\d.]*)'
const GIVEN = { push: REPO, merge: `${REPO}|\\S+ (?:in)?to (?:the )?(?:main|master|develop|trunk)(?!\\p{L})${THERE}`, publish: `${REPO}|${MARK}|(?:the |this |a )?(?:new )?(?:release|version|package|site|website|app|page)(?=\\s*(?:[.,;!?]|$|(?:to|on|now|and|then)(?!\\p{L})))`,
  delete: '(?:the|this|that|these|those|all|every|my|our|your|old|unused|both|its?)', send: '(?:the|this|that|these|those|all|my|our|your|an?|him|her)', pay: '(?:the|this|that|these|those|all|my|our|your|an?|for)' }
const HANDED = `(?:it|this|that|them|these|those|all|everything)(?!\\p{L})${TAIL}|${TAIL.slice(3, -1)}`
const LOOSE = '(?:it|this|that|them|these|those|all|everything|now|please)(?!\\p{L})|[.,;!?]|$'
/** What happens each time something else happens is a feature. Nobody allowed it to happen now. */
const EACH_TIME = W('automatically|when(?:ever)?|(?:only )?if|once|every time|each time|\\p{L}+(?:ınca|ince|unca|ünce)|otomatik\\p{L}*|her \\p{L}+(?:da|de|ta|te)')
const TR_OBJECT = { merge: '(?:bunu|şunu|onu|bunları|hepsini|her şeyi|branch(?:\'?(?:i|ini|leri|lerini))?|dal(?:ı|ını|ları|larını)?|pr(?:\'?(?:i|yi|ini|ları))?|değişiklik(?:i|leri|lerini)|main\\S*|develop\\S*|\\p{L}+(?:ınca|ince|unca|ünce))' }
/** Only as the order itself: "merge it" names it, "finish the merge dialog" speaks of it. English orders begin with the verb, Turkish ones end with it. */
const NAMED = Object.fromEntries(Object.entries(HEAVY).map(([name, [en, tr]]) => [name, new RegExp(`(?:^|[.,;]\\s+|(?<!\\p{L})(?:and|then)\\s+)(?:${plain(en)})(?!\\p{L})(?=\\s*(?:${plain(['push', 'merge', 'publish'].includes(name) ? HANDED : LOOSE)}|(?:${GIVEN[name]})(?!\\p{L})))|${TR_OBJECT[name] ? `(?:^|(?<!\\p{L})${plain(TR_OBJECT[name])}\\s+(?:\\p{L}+\\s+)?)` : '(?<!\\p{L})'}(?:${plain(tr)})(?=${plain(POLITE)}\\s*(?:[.,;!?]|$|(?:ve|sonra)\\s))|(?<!\\p{L})main'?e at(?!\\p{L})${name === 'merge' ? '' : '(?!)'}`, 'iu')]))
const VERB = Object.fromEntries(Object.entries(HEAVY).map(([name, [en, tr]]) => [name, new RegExp(`^(?:${plain(en)})(?!\\p{L})|(?<!\\p{L})(?:${plain(tr)})$`, 'iu')]))
const NEGATED = { push: 'push(?:lama\\p{L}*| yapma\\p{L}*| etme\\p{L}*)', merge: 'birleştirme(?:yin|den)?', publish: 'yayınlama(?:yın|dan)?|yayına alma(?:yın|dan)?', delete: 'silme(?:yin|den)|kaldırma(?:yın|dan)', send: 'gönderme(?:yin|den)?', pay: 'ödeme(?:yin|den)' }
const THING = /(?<!\p{L})(?:it|that|this|them|these|bunu|sunu|onu|bunlar\p{L}*|su|bu)(?!\p{L})/iu
const EMPTY = new Set('please lütfen just now şimdi thing things idea ideas fikir fikri first ilk ilkini one ones what whatever make made got get getting have has had can could would will want like need too very much more çok daha biraz bir işi işine iş şey şeyi project proje projeyi work working çalış them these those there here its our your you burada orada bunu şunu onu bunları also ayrıca then sonra ama fakat but still again tekrar yine yap yapalım done doing'.split(' ').map(plain))

const AT_WORK = ['faster', 'bug', 'look', 'simplify', 'build', 'remove']
const CHANGES = [...AT_WORK, 'continue', 'finish', 'undo', 'run', 'agree']
const NEEDS_THING = ['continue', 'finish', 'undo', 'remove', 'faster', 'bug', 'look', 'simplify', 'build']
export const ACTS = ['continue', 'status', 'question', 'discover', 'run', 'bug', 'faster', 'look', 'simplify', 'decide', 'plan', 'build', 'finish', 'remember', 'undo', 'remove', 'agree', 'hold', 'thanks']
/** The kind of discover.mjs, for the record and the method of the work. */
const KIND = { bug: 'bug', faster: 'performance', look: 'user experience', simplify: 'simplification', remove: 'simplification' }
/** The skill that knows the way, where it is installed. */
const SKILL = { question: 'investigate', discover: 'improve-codebase', faster: 'optimize', look: 'design-interface', decide: 'weigh-options', plan: 'plan-work', finish: 'finish-batch', remember: 'remember' }

const tidy = (t) => t.replace(/İ/g, 'i').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim()
const bare = (t) => tidy(t).replace(/^(?:(?:and|but|then|also|now|please|ve|ama|sonra|ayrıca|lütfen|şimdi|hey|so)[\s,]+)+/iu, '').replace(/^(?:can|could|would) you (?:please )?|^(?:i(?:'d| would) like (?:you )?to|i want (?:you )?to|let's) /iu, '').replace(/[\s,;:]+(?:please|lütfen)?$/iu, '')
/** "The delete button does not work" and "undo doesn't work" begin with a verb and give no order. */
const FAULT = W("(?:does|do|did|is|are|was)(?:n't| not)|doesnt|isnt|needs?|broken|fails?|crash\\p{L}*")
const order = (t) => {
  const x = plain(bare(t)).replace(/[.!?]+$/, '')
  const act = ORDERS.find(([, ...ways]) => ways.some((re) => re.test(x)))?.[0] ?? null
  if (!['finish', 'remove', 'undo'].includes(act)) return act
  if (FAULT.test(x)) return null
  // A word such as merge or release that hands nothing over is part of the wish: something is to be built.
  if (!['push', 'merge', 'publish', 'send', 'delete'].some((name) => VERB[name].test(x))) return act
  const named = Object.keys(NAMED).filter((name) => NAMED[name].test(x))
  // "Merge it when the checks pass" is still about finishing, though no yes for now. "Send a mail when an order comes" is a feature.
  return named.some((name) => ['push', 'merge', 'publish'].includes(name)) || (named.length && !EACH_TIME.test(x)) ? act : 'build'
}
const sign = (t) => SIGNS.find(([, re]) => re.test(plain(bare(t)).replace(/[.!]+$/, '')))?.[0] ?? null
/** Two durations are still a wish for a run; which one is asked at its start. */
const timed = (t) => { try { return !!minutesIn(t) } catch { return true } }
export const actOf = (t) => (AGREE.test(plain(bare(t))) || BEGIN.test(plain(bare(t)).replace(/[.!]+$/, '')) ? 'agree' : /^(?:no|nope|hayir)$/iu.test(plain(bare(t)).replace(/[.!]+$/, '')) ? 'hold' : timed(t) && BY_ITSELF.test(plain(t)) ? 'run' : order(t) ?? sign(t))

/** What the words forbid, and the words without it: "but don't push" is a limit and no wish. */
export function limitsIn(text) {
  const not = []
  let rest = tidy(text)
  for (const name of Object.keys(HEAVY)) {
    const source = anyOf(name)
    const all = [new RegExp(`(?:[,;]\\s*)?(?:(?:and|but)\\s+)?(?:please\\s+)?(?:(?:i\\s+)?(?:don'?t|do not) want (?:you|it|this|that|them|anything)(?: to)?(?: be)?|no need to|nothing (?:should|must|may|is to) be|ask me (?:first )?before(?: you)?|don'?t|do not|never|without)\\s+(?:\\p{L}+\\s+)?(?:${plain(source)}|${{ delete: 'deleting|deleted|removed', merge: 'merging|merged', push: 'pushing|pushed', publish: 'publishing|deploying|releasing|published|deployed|released', send: 'sending|sent', pay: 'paying|buying|paid|bought' }[name]})(?!\\p{L})[^.,;!?]*`, 'iu'), new RegExp(`(?:[,;]\\s*)?(?:(?:ve|ama|fakat)\\s+)?(?:${plain(NEGATED[name])})(?!\\p{L})(?=\\s*(?:[.,;!?]|$)|\\s+(?!buton|tarih|sayfa|ekran|sure|islem|adim|not|hata|dugme|ayar))`, 'iu')]
    for (const re of all) { const m = re.exec(plain(rest)); if (m) { not.push(name); rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}` } }
  }
  return { not: [...new Set(not)], rest: tidy(rest) }
}
const orders = (t) => !!order(t) || (/^make /i.test(bare(t)) && !!sign(t))
const PRAISE = "(?:thanks?|thank you|thx|great|perfect|nice|good(?: job)?|cool|super|harika|mukemmel|tesekkur\\p{L}*|sag ?ol\\p{L}*|eline saglik|begendim|guzel olmus)(?:[\\s,.!]+(?:a lot|so much|very much|cok|ederim))*"
/** Nothing but thanks: nothing begins, and nothing has to be asked. */
const THANKS = new RegExp(`^${PRAISE}(?:[\\s,.!]+${PRAISE})*[\\s.!]*$`, 'iu')
/** Thanks in front of something else, which is what counts. */
const BEFORE = new RegExp(`^${PRAISE}\\s*(?:[,.!:]+\\s*(?:(?:but|now|ama|simdi)\\s+)?|\\s(?:but|ama)\\s+)(?=\\p{L})`, 'iu')
/** Several wishes in one text. "and" and a comma separate only two orders: "the login and signup pages" is one thing. */
export function pieces(text) {
  const strong = text.split(/(?<=[.!?;\n])\s+|;\s*|\s*,?\s+(?:and then|then|after that)\s+|,\s*(?:sonra|ard[ıi]ndan|ayr[ıi]ca|also)\s+/iu).map((t) => t.trim()).filter((t) => /\p{L}/u.test(t))
  const out = []
  for (let s of strong) {
    if (THANKS.test(plain(s))) { if (strong.every((x) => THANKS.test(plain(x))) && !out.length) out.push({ say: s, act: 'thanks' }); continue }
    s = s.slice(BEFORE.exec(plain(s))?.[0].length ?? 0)
    // "Yes, and add a link" answers and asks; "yes, bring them in" only answers.
    const answer = ANSWER.exec(plain(s))
    const after = answer ? s.slice(answer[0].length) : ''
    if (answer && !AGREE.test(plain(bare(s)))) {
      const act = /^(?:no|nope|hayir)$/i.test(answer[1]) ? 'hold' : 'agree'
      const more = !!after && ![null, 'agree', act].includes(actOf(after))
      out.push({ say: more ? s.slice(0, answer[0].length).trim() : s, act })
      if (!more) continue
      s = after
    }
    let left = s
    const parts = []
    for (const m of [...s.matchAll(/\s*,?\s+(?:and|ve)\s+|,\s+/giu)].reverse()) {
      const [a, b] = [left.slice(0, m.index), left.slice(m.index + m[0].length)]
      if (orders(a) && orders(b)) { parts.unshift(b); left = a }
    }
    for (const p of [left, ...parts]) {
      const act = actOf(p)
      const before = out.at(-1)
      // A sentence without a wish of its own explains the one before; the same act on "it" is one act.
      if (before && (!act || (act === before.act && THING.test(plain(p))) || (act === 'remember' && before.act === 'remember'))) before.say += `. ${p}`
      else out.push({ say: p, act })
    }
  }
  return out
}

const alike = (a, b) => { if (a === b) return true; let n = 0; while (n < Math.min(a.length, b.length) && a[n] === b[n]) n++; return n >= 4 && (n === Math.min(a.length, b.length) || n >= 0.6 * Math.max(a.length, b.length)) }
/** The words that name a thing, without those that only say what to do with it. */
const topicOf = (piece) => {
  let t = plain(bare(piece))
  for (const [, ...ways] of [...ORDERS, ...SIGNS]) for (const re of ways) t = t.replace(new RegExp(re.source, `${re.flags}g`), ' ')
  for (const name of Object.keys(HEAVY)) t = t.replace(new RegExp(W(anyOf(name)).source, 'giu'), ' ')
  return [...wordsOf(t)].filter((w) => !EMPTY.has(w))
}
/** @returns {found: the one it means, or null, choice: those between which nothing decides, bare: it names no thing at all} */
export function refer(piece, act, scene) {
  const all = [...(scene.open ?? []).map((x) => ({ ...x, from: 'open' })), ...(scene.ideas ?? []).map((x) => ({ ...x, from: 'idea' })), ...(scene.past ?? []).map((x) => ({ ...x, from: 'past' }))]
  const topic = topicOf(piece)
  const none = { found: null, choice: [], bare: !topic.length }
  if (!NEEDS_THING.includes(act)) return none
  if (topic.length) {
    const scored = all.map((x) => { const title = [...wordsOf(plain(tidy(x.title)))]; return { x, n: topic.filter((w) => title.some((v) => alike(w, v))).length } }).filter((s) => s.n && (act === 'continue' || s.n >= 2 || s.n === topic.length))
    const best = Math.max(0, ...scored.map((s) => s.n))
    const top = scored.filter((s) => s.n === best).map((s) => s.x)
    if (top.length === 1 || (top.length && top[0].here)) return { ...none, found: top[0] }
    if (top.length) return { ...none, choice: top }
    return act === 'continue' ? { ...none, choice: all.filter((x) => x.from === 'open'), unknown: true } : none
  }
  const open = all.filter((x) => x.from === 'open')
  const here = open.find((x) => x.here)
  if (here) return { ...none, found: here }
  if (open.length) return open.length === 1 ? { ...none, found: open[0] } : { ...none, choice: open }
  const past = all.filter((x) => x.from === 'past')
  return past.length === 1 && act !== 'remove' ? { ...none, found: past[0] } : { ...none, choice: past }
}

const REACTION = /^(?:begenmedim|i (?:do not|don't) like (?:it|this|that)|that'?s not what i (?:meant|wanted)|not what i meant|bunu demedim|oyle degil)(?:[\s,.!]+(?:a lot|so much|very much|cok|ederim|great|perfect))*[.!]*$/iu
const FIXED = /^"(.+?)" means (\w+)/
/** Corrections the owner made in their own words. They choose between ways of working, never what needs a yes. */
const learned = (piece, prefs) => prefs.filter((l) => l.kind === 'preference').flatMap((l) => {
  const [, phrase, act] = FIXED.exec(l.lesson) ?? []
  const said = phrase ? [...wordsOf(plain(tidy(phrase)))] : []
  const here = wordsOf(plain(tidy(piece)))
  return said.length && said.every((w) => here.has(w)) && ACTS.includes(act) && !['run', 'finish', 'undo', 'remove', 'agree', 'hold'].includes(act) ? [{ act, id: l.id, heard: l.status === 'preference', at: l.added ?? '' }] : []
}).sort((a, b) => b.at.localeCompare(a.at))
const fewer = (prefs) => prefs.some((l) => l.status === 'preference' && (/\b(?:fewer|less|no)\b.*\bquestions?\b|\bask\b.*\bless\b/i.test(l.lesson) || (l.effect === 'less' && l.when.some((w) => /^questions?$/i.test(w)))))

/**
 * @param scene {open: [{id, title, here, next}], ideas, past, prefs}, the best known first
 * @returns {objectives: [{say, act, sure, refers, learned}], yes, not, ask: {why, choice} | null, assumed}
 */
export function interpret(text, scene = {}) {
  const { not, rest } = limitsIn(text)
  const prefs = scene.prefs ?? []
  const assumed = []
  let ask = null
  const yes = []
  const objectives = pieces(rest).map((p) => {
    const taught = learned(p.say, prefs)
    // Only what the words themselves say is a yes. It is read before anything learned is applied.
    if (['finish', 'remove', 'undo'].includes(p.act) && !EACH_TIME.test(plain(p.say))) for (const [name, re] of Object.entries(NAMED)) if (re.test(plain(bare(p.say))) && !not.includes(name)) yes.push(name)
    if (p.act === 'undo') yes.push('delete')
    const heavy = ['finish', 'undo', 'remove', 'run', 'agree', 'hold', 'thanks'].includes(p.act)
    const use = heavy ? null : taught.find((t) => t.heard)
    const act = use?.act ?? p.act ?? 'build'
    const r = refer(p.say, act, scene)
    if (!r.found && NEEDS_THING.includes(act) && (r.bare || r.choice.length)) {
      // Going on with the wrong thing costs a little; deleting or publishing it does not come back.
      if (r.choice.length && !r.unknown && !['finish', 'undo', 'remove'].includes(act) && fewer(prefs)) { r.found = r.choice[0]; assumed.push('latest') } else ask ??= { why: r.choice.length ? 'which' : 'what', act, choice: r.choice.slice(0, 4).map(({ id, title }) => ({ id, title })) }
    }
    // "I don't like it" names nothing that could begin.
    if (!p.act && !use && REACTION.test(plain(bare(p.say)))) ask ??= { why: 'what', act: null, choice: [] }
    if (!p.act && !use) assumed.push('act')
    return { say: p.say, act, sure: !!(p.act || use), refers: r.found, ...(use ? { learned: use.id } : {}), ...(!use && taught.length && !heavy ? { maybe: taught[0].act } : {}) }
  })
  if (!objectives.length) return { objectives, yes: [], not, ask: { why: 'what', act: null, choice: [] }, assumed }
  // "Go on" together with something else named is no question about the first.
  return { objectives, yes: [...new Set(yes)], not, ask, assumed: [...new Set(assumed)] }
}

/** What the records of this clone hold. */
export function sceneOf(cwd = ROOT, c = config(), now = Date.now()) {
  const branch = currentBranch(cwd)
  const branches = git(['branch', '--format=%(refname:short)'], { cwd, allowFail: true }).split('\n').filter(Boolean)
  const dir = join(learningDir(cwd), 'work')
  const work = !existsSync(dir) ? [] : readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => {
    const x = load(`work/${f.slice(0, -5)}`, null, cwd)
    const on = branches.find((b) => slug(b) === f.slice(0, -5))
    return x?.title && on ? [{ id: x.id, title: x.title, here: on === branch, branch: on, at: x.started ?? '', next: on === branch ? null : `git switch ${on}` }] : []
  })
  const first = standing(cwd, now)[0]
  const here = work.find((x) => x.here)
  if (here) here.next = first?.next
  else if (first) work.push({ id: null, title: first.text, here: true, branch, at: '', next: first.next })
  else if (!c.guard.mainBranches.includes(branch) && branch !== 'detached' && git(['rev-list', '--count', `${c.base}..HEAD`], { cwd, allowFail: true }).trim() > 0) work.push({ id: null, title: `the work on the branch ${branch}`, here: true, branch, at: '', next: `read "Current batch" in ${c.progressFile} and git log ${c.base}..HEAD` })
  const b = backlog(cwd)
  const ideas = Object.values(b.ideas).filter((x) => x?.title && [undefined, 'accepted'].includes(stateOf(b.decisions[x.id])))
  const past = readLog('attempts', cwd).filter((a) => a.title && a.state !== 'rejected' && daysSince(a.at, now) <= 14).reverse()
  const known = lessons(cwd, c).filter((l) => !l.unfit && !over(l))
  return {
    open: work.sort((x, y) => y.here - x.here || y.at.localeCompare(x.at)),
    ideas: ideas.sort((x, y) => (stateOf(b.decisions[y.id]) === 'accepted') - (stateOf(b.decisions[x.id]) === 'accepted')).map(({ id, title }) => ({ id, title })),
    past: past.filter((a, i) => past.findIndex((x) => x.id === a.id) === i).slice(0, 5).map(({ id, title }) => ({ id, title })),
    prefs: known.filter((l) => l.kind === 'preference'), known,
  }
}

const quoted = (t) => JSON.stringify(redact(t).replace(/["`$\\]/g, '')).slice(0, 170)
/** The existing way for one wish: a command, or a skill if it is installed. */
export function wayOf(o, cwd = ROOT) {
  const skill = SKILL[o.act] && present([, , , SKILL[o.act]], cwd) ? SKILL[o.act] : null
  const withSkill = (or) => (skill ? `the skill ${skill}` : or)
  const begin = o.refers?.from === 'open' ? `go on in "${o.refers.title}"${o.refers.next ? `: ${o.refers.next}` : ''}` : `node .ai-kit/flow.mjs begin ${o.refers?.from === 'idea' ? o.refers.id : `${quoted(o.say)}${KIND[o.act] ? ` --kind "${KIND[o.act]}"` : ''} --files <those it is about>`}`
  switch (o.act) {
    case 'agree': return 'do exactly what you asked about last, and nothing beyond it. Without such a question: ask'
    case 'thanks': return 'nothing to begin and nothing to ask; answer in a few words'
    case 'hold': return 'stop and leave everything as it is. A piece of work that ends with this: flow.mjs drop --why; an idea put off: discover.mjs defer <id> --why'
    case 'continue': return o.refers ? o.refers.from === 'open' ? o.refers.next ?? 'node .ai-kit/flow.mjs' : begin : 'node .ai-kit/flow.mjs'
    case 'status': return 'node .ai-kit/flow.mjs, then answer in two or three sentences'
    case 'question': return withSkill('node .ai-kit/where.mjs <term>, then read and answer')
    case 'discover': return withSkill('node .ai-kit/discover.mjs')
    case 'run': return existsSync(join(cwd, '.claude/skills/improve/SKILL.md')) ? `the owner starts it with one line, give it to them: /improve ${o.say.replace(/\s+/g, ' ')}` : 'work of several hours by itself needs the component intelligence; until then one piece of work at a time'
    case 'decide': return withSkill('compare two or three ways, recommend one')
    case 'plan': return withSkill('node .ai-kit/plan.mjs')
    case 'finish': return withSkill('node .ai-kit/verify.mjs, then report')
    case 'remember': return withSkill('node .ai-kit/memory.mjs feedback "<what follows>" --said "<their words>" --when "<where it holds>"')
    case 'undo': return 'show which commits or files that takes back, then git revert; what is not committed goes only after their yes'
    default: return `${begin}${skill ? `; then the skill ${skill}` : ''}`
  }
}
const YES = { push: 'push', merge: 'merge', publish: 'publish or deploy', delete: 'delete or discard', send: 'send something', pay: 'spend money' }

/** Everything a session or the page needs about one sentence. */
export function understand(text, { cwd = ROOT, c = config(), places = true } = {}) {
  const scene = sceneOf(cwd, c)
  const r = interpret(text, scene)
  const objectives = r.objectives.map((o) => {
    let files = []
    if (places && AT_WORK.includes(o.act) && o.refers?.from !== 'open') try { files = reading(o.say, { cwd, c }).read.slice(0, 3).map((x) => x.path) } catch { /* no history, or nothing to read yet */ }
    return { ...o, way: wayOf(o, cwd), changes: CHANGES.includes(o.act), files }
  })
  const known = relevant(scene.known, { text, files: objectives.flatMap((o) => o.files), limit: 3, c }).filter((l) => ['preference', 'decision'].includes(l.kind) && !FIXED.test(l.lesson))
  return { id: shortId(`${text}\0${Date.now()}`), ...r, objectives, known: known.map(({ id, lesson, kind, status }) => ({ id, lesson, by: kind === 'decision' ? 'decided here' : status === 'preference' ? 'the owner said' : 'reported' })) }
}

const WHY = { what: 'nothing in the records says what this is about', which: 'it fits more than one thing' }
export function tell(u) {
  if (u.objectives.length && u.objectives.every((o) => o.act === 'thanks')) return `thanks: ${u.objectives[0].way}`
  const many = u.objectives.length > 1
  return [
    ...u.objectives.flatMap((o, i) => [
      `${many ? `${i + 1}. ` : ''}${o.act}${o.sure ? '' : ' (a guess: no word says so)'}${many ? `: "${redact(o.say)}"` : ''}${o.refers ? ` - about "${o.refers.title}"${o.refers.from === 'past' ? ', which was finished or given up' : ''}` : ''}${o.learned ? ` (the owner corrected this before, ${o.learned})` : o.maybe ? ` (it may mean ${o.maybe}: somebody reported that, the owner's own words are not recorded)` : ''}`,
      `   way: ${o.way}`, ...(o.files.length ? [`   probably in: ${o.files.join(', ')} (found by words; look before you rely on it)`] : []),
    ]),
    ...(many ? ['In this order, each with its own "begin" and its own commit; one branch if they belong together.'] : []),
    ...u.known.map((l) => `known, ${l.by}: ${l.lesson} (${l.id})`),
    u.yes.length ? `They named: ${u.yes.map((x) => YES[x]).join(', ')}. That covers what they named and nothing similar; guard and checks still decide.` : u.objectives.some((o) => o.changes) ? 'Not said, so not allowed by this: push, merge, publish, delete for good, spend, change permissions.' : 'Reads and answers; changes no file of the project.',
    ...(u.not.length ? [`They forbid: ${u.not.map((x) => YES[x]).join(', ')}.`] : []),
    u.ask ? `ASK, unless the conversation answers it: ${WHY[u.ask.why]}${u.ask.choice.length ? `: ${u.ask.choice.map((x) => `"${x.title}"`).join(' or ')}` : ''}. One question, in their words.` : `No question needed.${u.assumed.includes('latest') ? ' Several things fit and they want fewer questions: the latest was taken. Say so.' : ' Say in one sentence what you take it for, then begin.'}`,
    `If they correct you: node .ai-kit/intent.mjs was ${u.id} wrong --meant <${ACTS.slice(0, 4).join('|')}|...>`,
  ].join('\n')
}

/* ---------- what it costs the owner ---------- */

/** What the owner typed in the sessions of this folder: when, for counting. Nothing of it is printed or kept. */
export function typedIn(lines, roots = []) {
  const out = { prompts: [], questions: [] }
  for (const l of lines) {
    if (!l.includes('"human"') && !l.includes('AskUserQuestion')) continue
    let r
    try { r = JSON.parse(l) } catch { continue }
    if (r.isSidechain || foreign(r.cwd, roots)) continue
    if (r.type === 'assistant') { for (const x of r.message?.content ?? []) if (x.type === 'tool_use' && x.name === 'AskUserQuestion') out.questions.push(r.timestamp); continue }
    if (r.type !== 'user' || r.isMeta || r.origin?.kind !== 'human') continue
    out.prompts.push({ at: r.timestamp })
  }
  return out
}
const share = (n, of) => (of ? Math.round((100 * n) / of) / 100 : null)
/** Every number with what it was counted from; null is "nobody knows yet", never zero. */
export function measured({ intents, attempts, prompts, questions, since }) {
  const recent = (x) => x.at >= since
  const asked = intents.filter((x) => recent(x) && x.acts)
  const verdicts = new Map(intents.filter((x) => recent(x) && x.verdict).map((x) => [x.of, x]))
  const judged = [...verdicts.values()]
  const done = attempts.filter((a) => recent(a) && a.state === 'done' && a.minutes >= 0)
  const spans = done.map((a) => { const from = new Date(Date.parse(a.at) - a.minutes * 60_000).toISOString(); return prompts.filter((p) => p.at > from && p.at <= a.at).length })
  return {
    finished: done.length,
    // The one that began it was typed before "begin", so it is added to what fell into the time of the work.
    promptsPerObjective: done.length && prompts.length ? Math.round(10 * (1 + spans.reduce((a, b) => a + b, 0) / done.length)) / 10 : null,
    withoutIntervention: prompts.length ? share(spans.filter((n) => !n).length, done.length) : null,
    interpreted: asked.length, clarification: share(asked.filter((x) => x.ask).length, asked.length), questions: questions.filter((at) => at >= since).length,
    judged: judged.length, wrong: share(judged.filter((x) => x.verdict === 'wrong').length, judged.length), aligned: share(judged.filter((x) => x.verdict === 'right').length, judged.length),
  }
}
export function measure(cwd = ROOT, days = 30, dir = sessionsDir(cwd), now = Date.now(), c = config()) {
  // The owner's switch for reading what was typed holds here as well.
  const files = c.prompting.read && existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f)).filter((f) => { const s = statSync(f); return daysSince(s.mtime.toISOString(), now) <= days && s.size < 200e6 }) : []
  const all = files.map((f) => typedIn(readFileSync(f, 'utf8').split('\n'), [cwd]))
  return measured({ intents: readLog('intents', cwd), attempts: readLog('attempts', cwd), prompts: all.flatMap((x) => x.prompts).sort((a, b) => a.at.localeCompare(b.at)), questions: all.flatMap((x) => x.questions), since: new Date(now - days * 86_400_000).toISOString() })
}
export function measureText(m, days) {
  const p = (n) => (n === null ? 'not known yet' : `${Math.round(100 * n)}%`)
  return [
    `last ${days} days`,
    `messages of the owner per finished piece of work: ${m.promptsPerObjective ?? 'not known yet'} (${m.finished} finished)`,
    `finished without a further message: ${p(m.withoutIntervention)}`,
    `sentences where the records called for a question: ${p(m.clarification)} (of ${m.interpreted}); questions really asked in a dialog: ${m.questions}`,
    `taken for something else, in the owner's judgement: ${p(m.wrong)} (of ${m.judged} judged)`,
    `delivered what was meant: ${p(m.aligned)} (of ${m.judged} judged)`,
    'what was said again, and why: node .ai-kit/debt.mjs',
    ...(m.interpreted && m.judged < 10 ? ['Fewer than ten were judged: these shares say little.'] : []),
  ].join('\n')
}

export function main(argv, cwd = ROOT, c = config()) {
  const o = options(argv, { flags: ['json', 'look'] })
  const [command, id, verdict] = o._
  if (command === 'measure' && o._.length === 1) {
    const days = Number(o.days ?? 30)
    if (!(days > 0)) throw new Error('--days: a number')
    const m = measure(cwd, days)
    return o.json ? JSON.stringify(m) : measureText(m, days)
  }
  if (command === 'was' && /^[0-9a-f]{8}$/.test(id ?? '')) {
    const x = readLog('intents', cwd).findLast((y) => y.id === id && y.acts)
    if (!x) throw new Error(`nothing was interpreted as ${id}`)
    if (!['right', 'partly', 'wrong'].includes(verdict)) throw new Error('was <id> right|partly|wrong')
    if (o.meant !== undefined && !ACTS.includes(o.meant)) throw new Error(`--meant is one of ${ACTS.join(', ')}`)
    log('intents', { of: id, verdict, ...(o.meant ? { meant: o.meant, took: x.acts } : {}) }, cwd)
    if (verdict !== 'wrong' || !o.meant) return `noted: ${verdict}`
    return `noted. If the same words will mean that again, keep it, with what they really typed; only then it counts next time:\nnode .ai-kit/memory.mjs feedback '"<the words that misled you>" means ${o.meant}' --said "<their whole sentence of correction>" --when "<topic>"`
  }
  const text = (o.text ?? (command === '-' ? readFileSync(0, 'utf8') : o._.join(' '))).trim()
  if (!text) throw new Error('intent.mjs "<the owner\'s words>" | was <id> right|partly|wrong | measure')
  if (text.length > 4000) throw new Error('that is more than a request: read it yourself, then plan.mjs or flow.mjs begin')
  const u = understand(text, { cwd, c, places: !o.look })
  // What was typed is not kept, only what it was taken for.
  if (!o.look) log('intents', { id: u.id, acts: u.objectives.map((x) => x.act), ask: u.ask?.why ?? null, refers: u.objectives.map((x) => x.refers?.id ?? null), yes: u.yes, not: u.not, assumed: u.assumed, branch: currentBranch(cwd) }, cwd)
  return o.json ? JSON.stringify(u) : tell(u)
}
if (isMain(import.meta.url)) cli((argv) => main(argv))
