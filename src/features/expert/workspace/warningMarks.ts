import type { TranslateFn } from '../../../i18n'
import { parseWarnings } from '../../../shared/lib/grounding'
import { locateSentence, type SentenceMark } from '../../../shared/lib/reportCitations'
import { warningSection } from '../../../shared/lib/warningFix'
import type { SectionKey } from '../../../shared/types'

const SERIOUS = new Set(['overclaim', 'unknown_ref'])

/** Every sentence a warning quotes (“…” or "…"), cleaned the way the warnings card cleans one. */
export function quotedSentences(detail: string): string[] {
  const out: string[] = []
  for (const m of detail.matchAll(/“(.+?)”|"(.+?)"/gs)) {
    const q = (m[1] ?? m[2] ?? '').replace(/…$/, '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/[.\s]+$/, '').trim()
    if (q) out.push(q)
  }
  return out
}

/**
 * Underlines for the sentences the rule checks warned about (no model call): the warnings card
 * already quotes them, so the specialist sees the doubt where they read. A warning marked wrong,
 * a system note, or a sentence that has since changed gets no mark. A warning that names a
 * section marks only that section.
 */
export function warningMarks(
  text: string,
  key: SectionKey,
  warnings: readonly string[] | null | undefined,
  wrong: ReadonlySet<string> = new Set(),
  t?: TranslateFn,
): SentenceMark[] {
  const out: SentenceMark[] = []
  for (const w of parseWarnings(warnings, t)) {
    if (w.kind === 'system' || wrong.has(w.raw)) continue
    const named = warningSection(w.raw)
    if (named && named !== key) continue
    const serious = SERIOUS.has(w.kind)
    for (const quote of quotedSentences(w.detail)) {
      const at = locateSentence(text, quote)
      if (!at || out.some((o) => at.start < o.end && o.start < at.end)) continue
      out.push({ ...at, tone: serious ? 'conflict' : 'check', label: serious ? 'contradicted' : 'unsupported', note: w.title })
    }
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Verdict marks win where both cover the same words; warning marks fill the rest. */
export function mergeMarks(primary: SentenceMark[], extra: SentenceMark[]): SentenceMark[] {
  const kept = extra.filter((e) => !primary.some((p) => e.start < p.end && p.start < e.end))
  return [...primary, ...kept].sort((a, b) => a.start - b.start)
}
