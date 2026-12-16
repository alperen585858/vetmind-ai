/**
 * "4 hafta sonra kontrol önerilir" in a report, as weeks. Offered to the specialist as a reminder for
 * the clinic; never set by itself. Better to miss a sentence than to misread one, so it wants an
 * interval that lies ahead, a repeat examination and a recommendation together in one sentence.
 * Under the heading "Recommendations" (`advice`) the recommending word is implied.
 */
const NUMBERS: Record<string, number> = {
  bir: 1, iki: 2, üç: 3, dört: 4, altı: 6, sekiz: 8, one: 1, two: 2, three: 3, four: 4, six: 6, eight: 8, twelve: 12,
}
const N = `(\\d{1,3}|${Object.keys(NUMBERS).join('|')})`
const RANGE = '(?:\\s*(?:-|–|to|ila)\\s*\\d{1,3})?'
const START = '(?<![\\p{L}\\d.,/-])'
const AHEAD = [
  new RegExp(`${START}${N}${RANGE}\\s*(gün|hafta|ay)\\s+(?:sonra|içinde|sonunda)`, 'iu'),
  new RegExp(`${START}(?:in|after|within)\\s+${N}${RANGE}\\s*(day|week|month)s?(?!\\p{L})`, 'iu'),
  new RegExp(`${START}${N}[- ](day|week|month)[- ](?:follow|recheck|repeat)`, 'iu'),
]
const REPEAT = /kontrol|takip|tekrar|yeniden|follow[- ]?up|recheck|repeat|re-?imag|re-?evaluat/iu
const ADVISED = /öneril(?:ir|di|mekte)|öneri(?:yoruz|yorum)|tavsiye ed|uygun ol|gerekir|recommend|advis|suggest|should/iu
/** This study itself: "4 hafta sonra yapılan kontrol". */
const DONE = /yapıl(?:an|dı|mış)|çekilen|performed|obtained/iu
const NOT_NEEDED = /gerekme|gerekli değil|gerek yok|önerilme|(?<!\p{L})(?:not|no)(?!\p{L})/iu
const DAYS: Record<string, number> = { gün: 1, day: 1, hafta: 7, week: 7 }
/** As the approval dialog counts them: a month is 4 weeks, half a year 26. */
const MONTHS: Record<number, number> = { 1: 4, 2: 8, 3: 12 }

export function recheckInText(text: string, advice = false): { weeks: number; sentence: string } | null {
  for (const raw of text.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.replace(/İ/g, 'i').trim()
    if (!REPEAT.test(sentence) || NOT_NEEDED.test(sentence)) continue
    if (!ADVISED.test(sentence) && (!advice || DONE.test(sentence))) continue
    const found = AHEAD.map((re) => re.exec(sentence)).find(Boolean)
    if (!found) continue
    const n = NUMBERS[found[1].toLowerCase()] ?? Number(found[1])
    const unit = found[2].toLowerCase()
    const weeks = unit in DAYS ? Math.round((n * DAYS[unit]) / 7) : (MONTHS[n] ?? Math.round((n * 52) / 12))
    if (weeks >= 1 && weeks <= 104) return { weeks, sentence: raw.trim() }
  }
  return null
}
