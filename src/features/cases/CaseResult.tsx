import type { ReactNode } from 'react'
import { useLocale } from '../../shared/shell/LocaleContext'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { CitedText } from '../../shared/ui/CitedText'
import { approverDisplay } from '../../shared/lib/reviewer'
import { fmtDate } from '../../shared/lib/format'
import type { VetCase } from '../../shared/types'

/**
 * A finished case at a glance: the study beside the radiologist's conclusion, word for word,
 * then what happened and a place to write. On a phone the same order in one column.
 */
export function CaseResult({ c, image, messages, prior }: { c: VetCase; image: ReactNode; messages: ReactNode; prior: ReactNode }) {
  const { t, locale } = useLocale()
  const draft = c.backendDraft
  const conclusion = draft?.impression?.text ?? c.report?.degerlendirme ?? ''
  const approver = approverDisplay(c)
  const history: { title: string; at?: string }[] = [
    { title: t('finishedCase.approved'), at: c.approvedAt || c.reportAvailableAt },
    { title: t('finishedCase.sent'), at: c.createdAt },
  ]
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-8">
      <div className="min-w-0">{image}</div>
      <div className="min-w-0 space-y-6 lg:row-span-2">
        <section aria-labelledby="case-result-title">
          <h2 id="case-result-title" className="font-display text-xl font-bold text-navy-900">
            {t('finishedCase.title')}
          </h2>
          <p className="mt-0.5 text-sm font-medium text-teal-700">
            {[t('finishedCase.approvedReport'), approver].filter(Boolean).join(' · ')}
          </p>
          <div className="mt-3 max-w-[70ch]">
            {conclusion.trim() ? (
              <CitedText
                text={conclusion}
                citationMap={draft?.citation_map}
                sources={draft?.rag_citations}
                findings={c.backendFindings?.findings}
                className="text-base leading-relaxed text-navy-900"
              />
            ) : (
              <p className="text-sm text-slate-600">{t('finishedCase.noConclusion')}</p>
            )}
          </div>
          <LocalizedLink
            to={`/raporlar/${c.id}`}
            className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-teal-700 hover:underline"
          >
            {t('finishedCase.fullReport')}
          </LocalizedLink>
        </section>
        <section aria-labelledby="case-history-title" className="border-t border-slate-200 pt-5">
          <h2 id="case-history-title" className="text-sm font-semibold text-navy-900">
            {t('finishedCase.history')}
          </h2>
          <ol className="mt-2 space-y-1.5 text-sm">
            {history.map((h) => (
              <li key={h.title} className="flex flex-wrap gap-x-2">
                <span className="font-medium text-navy-900">{h.title}</span>
                <span className="text-slate-600">{fmtDate(h.at, locale)}</span>
              </li>
            ))}
          </ol>
        </section>
        {messages}
      </div>
      <div className="min-w-0 empty:hidden">{prior}</div>
    </div>
  )
}
