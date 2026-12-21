import { BookOpen, ChevronDown } from 'lucide-react'
import type { BackendDraftReport } from '../../../shared/types'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { useNewDesign } from '../../../shared/design/useDesign'
import { reportSources } from './reportSources'

/** Short list of the knowledge-base passages behind the AI draft, shown above the editor. */
export function ReportSourcesBox({ draft }: { draft: BackendDraftReport | null | undefined }) {
  const { t } = useLocale()
  const newDesign = useNewDesign()
  const sources = reportSources(draft)
  if (!sources) return null

  const box = (
    <section
      aria-label={t('readingRoom.sources.title')}
      className="rounded-2xl bg-teal-50/60 px-4 py-3 text-sm ring-1 ring-inset ring-teal-100"
    >
      <p className="flex items-center gap-1.5 text-xs font-semibold text-teal-800">
        <BookOpen className="h-3.5 w-3.5" aria-hidden />
        {t('readingRoom.sources.title')}
        {sources.items.length ? <span className="font-normal text-teal-700">· {sources.items.length}</span> : null}
      </p>
      {sources.state === 'none' || sources.state === 'unrecorded' ? (
        <p className="mt-1 text-slate-600">{sources.state === 'none' ? t('readingRoom.sources.none') : t('readingRoom.sources.unrecorded')}</p>
      ) : (
        <>
          <ul className="mt-2 space-y-1">
            {sources.items.map((s, i) => (
              <li key={`${s.alias ?? ''}-${s.title}-${i}`}>
                <details className="group">
                  <summary
                    className="flex cursor-pointer list-none items-baseline gap-2 rounded-lg px-1 py-0.5 text-navy-900 hover:bg-white/70"
                    title={t('readingRoom.sources.showPassage')}
                  >
                    {s.alias ? (
                      <span className="shrink-0 rounded bg-white px-1.5 text-[11px] font-semibold text-teal-700 ring-1 ring-inset ring-teal-200">
                        {s.alias}
                      </span>
                    ) : null}
                    <span className="min-w-0">
                      <span className="font-medium">{s.title}</span>
                      {s.section ? <span className="text-slate-500"> · {s.section}</span> : null}
                    </span>
                  </summary>
                  <p className="mt-1 whitespace-pre-line rounded-lg bg-white px-3 py-2 text-xs leading-relaxed text-slate-700">
                    {s.passage}
                  </p>
                </details>
              </li>
            ))}
          </ul>
          {sources.state === 'retrieved' ? (
            <p className="mt-2 text-[11px] text-amber-800">{t('readingRoom.sources.retrievedNote')}</p>
          ) : null}
        </>
      )}
      {sources.limited ? (
        <p className="mt-2 text-[11px] text-amber-800">{t('readingRoom.sources.limited')}</p>
      ) : null}
      <p className="mt-2 text-[11px] text-slate-500">{t('readingRoom.sources.aiNote')}</p>
    </section>
  )

  // New design: one line that opens. A box that carries a warning always stays open.
  if (!newDesign || sources.limited || sources.state !== 'cited') return box
  return (
    <details className="vm-sources">
      <summary>
        <span>
          <b>{t('readingRoom.sources.title')} · {sources.items.length}</b>
          <small>{t('readingRoom.sources.aiNote')}</small>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
      </summary>
      {box}
    </details>
  )
}
