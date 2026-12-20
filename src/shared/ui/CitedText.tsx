import type { TranslateFn } from '../../i18n'
import { splitCitations } from '../lib/grounding'
import { useLocale } from '../shell/LocaleContext'
import type { BackendFinding, BackendRagCitation } from '../types'

export function ragAnchorId(sourceId: string) {
  return `rag-${sourceId}`
}

function focusSource(sourceId: string) {
  const el = document.getElementById(ragAnchorId(sourceId))
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('ring-2', 'ring-teal-400', 'bg-teal-50/60')
  window.setTimeout(() => el.classList.remove('ring-2', 'ring-teal-400', 'bg-teal-50/60'), 1600)
}

function findingTooltip(findingId: string, findings: BackendFinding[] | undefined, t: TranslateFn): string {
  const f = findings?.find((x) => x.finding_id === findingId)
  if (!f) return t('reportEditor.citedFinding', { id: findingId })
  const loc = f.anatomical_location ? `${f.anatomical_location}: ` : ''
  const status = f.finding_status ? ` (${f.finding_status})` : ''
  const desc = (f.description || '').trim()
  return desc ? `${loc}${desc}${status}` : t('reportEditor.citedFinding', { id: findingId })
}

/** Report text with [F1] / [S2] markers rendered as chips; source chips jump to the passage. */
export function CitedText({
  text,
  citationMap,
  sources,
  findings,
  className = '',
}: {
  text: string
  citationMap?: Record<string, string>
  sources?: BackendRagCitation[]
  /** Structured findings used for F# hover tooltips (description + location). */
  findings?: BackendFinding[]
  className?: string
}) {
  const { t } = useLocale()
  if (!citationMap || Object.keys(citationMap).length === 0) {
    return <p className={`whitespace-pre-line ${className}`}>{text}</p>
  }
  const byId = new Map((sources ?? []).map((s) => [s.source_id, s]))
  return (
    <p className={`whitespace-pre-line ${className}`}>
      {splitCitations(text).map((part, i) =>
        part.type === 'text' ? (
          <span key={i}>{part.value}</span>
        ) : (
          <span key={i} className="mx-0.5 inline-flex gap-1 align-baseline">
            {part.aliases.flatMap((alias, idx) => {
              // Hidden separator so copied / PDF-extracted text reads "F2, S2", not "F2S2".
              const sep =
                idx > 0
                  ? [
                      <span key={`${alias}-sep`} className="sr-only">
                        ,{' '}
                      </span>,
                    ]
                  : []
              const ref = citationMap[alias]
              if (!ref) {
                return [
                  ...sep,
                  <span
                    key={alias}
                    title={t('reportEditor.invalidCitation')}
                    className="rounded bg-rose-100 px-1 text-[11px] font-semibold text-rose-700 line-through"
                  >
                    {alias}
                  </span>,
                ]
              }
              if (alias.startsWith('S')) {
                const src = byId.get(ref)
                return [
                  ...sep,
                  <button
                    key={alias}
                    type="button"
                    onClick={() => focusSource(ref)}
                    title={src ? `${src.title} — ${src.section}` : ref}
                    className="rounded bg-teal-100 px-1 text-[11px] font-semibold text-teal-800 hover:bg-teal-200"
                  >
                    {alias}
                  </button>,
                ]
              }
              return [
                ...sep,
                <span key={alias} title={findingTooltip(ref, findings, t)} className="rounded bg-violet-100 px-1 text-[11px] font-semibold text-violet-800">
                  {alias}
                </span>,
              ]
            })}
          </span>
        ),
      )}
    </p>
  )
}
