import type { ReactNode } from 'react'
import { Check, Eye, GraduationCap, X } from 'lucide-react'
import { useLocale } from '../../shared/shell/LocaleContext'
import { displayFindingCode, displayFindingDescription } from '../../shared/lib/displayClean'
import { canBeReportFigure } from '../../shared/lib/evidenceFigure'
import type { BackendEvidenceReference, BackendFindings } from '../../shared/types'

export type EvidenceFocus = {
  evidenceId: string
  sop?: string | null
  frameIndex?: number | null
  bbox?: BackendEvidenceReference['bbox']
  overlayRef?: string | null
  origin?: string
  reviewStatus?: string
  /** Finding label for on-canvas F# overlay (only with verified bbox). */
  label?: string | null
}

/** Read-only AI findings + evidence review controls for the radiologist workspace. */
export function AIFindingsPanel({
  findings,
  analysisMode,
  onFocusEvidence,
  onReviewEvidence,
  onVerifyEvidence,
  selectedEvidenceId,
  canVerify = false,
  headerExtra,
}: {
  /** Shown next to the source badges, e.g. the model chip. */
  headerExtra?: ReactNode
  findings?: BackendFindings | null
  analysisMode?: string | null
  onFocusEvidence?: (focus: EvidenceFocus) => void
  onReviewEvidence?: (
    evidenceId: string,
    action: 'accept' | 'reject' | 'set_include',
    includeInReport?: boolean,
  ) => void
  /** P1.8 — training export verification (independent of accept). */
  onVerifyEvidence?: (evidenceId: string, action: 'verify' | 'unverify') => void
  selectedEvidenceId?: string | null
  canVerify?: boolean
}) {
  const { t } = useLocale()
  const items = findings?.findings ?? []
  const sourceKind = (findings?.source_kind || '').toUpperCase()
  const isReal = sourceKind === 'REAL'
  const mode = (analysisMode || '').toLowerCase()
  const marks = items.flatMap((f) => f.evidence_references ?? [])
  const reviewed = (st?: string | null) => st === 'accepted' || st === 'edited'
  const pending = marks.filter(
    (e) => (e.origin || 'ai_proposed') === 'ai_proposed' && !reviewed(e.review_status) && e.review_status !== 'rejected',
  ).length

  const focus = (ev: BackendEvidenceReference, label: string) =>
    onFocusEvidence?.({
      evidenceId: ev.evidence_id,
      sop: ev.sop_instance_uid,
      frameIndex: ev.frame_index,
      bbox: ev.bbox,
      overlayRef: ev.overlay_ref,
      origin: ev.origin || 'ai_proposed',
      reviewStatus: ev.review_status || 'pending',
      label,
    })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-sm font-semibold text-navy-900">
          {items.length ? t('ai.panel.headline', { n: items.length }) : t('ai.findingsEmpty')}
        </p>
        {items.length && marks.length ? (
          pending ? (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
              {t('ai.panel.pendingLine', { n: pending })}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
              <Check className="h-3 w-3" aria-hidden />
              {t('ai.panel.allDone')}
            </span>
          )
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {sourceKind && !isReal ? (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800 ring-1 ring-inset ring-amber-200">
              {sourceKind === 'MOCK' ? t('ai.panel.mock') : sourceKind}
            </span>
          ) : null}
          {mode && !isReal && mode !== sourceKind.toLowerCase() ? (
            <span className="text-[10px] text-slate-500">
              {t('ai.panel.mode', { mode: mode === 'mock' ? t('ai.panel.mock') : mode })}
            </span>
          ) : null}
          {headerExtra}
        </span>
      </div>
      {items.length ? <p className="text-xs leading-relaxed text-slate-500">{t('ai.panel.intro')}</p> : null}

      {items.length ? (
        <ol className="space-y-2.5">
          {items.map((f, findingIndex) => {
            const label = `F${findingIndex + 1}`
            const refs = f.evidence_references ?? []
            const firstWithImage = refs.find((ev) => ev.sop_instance_uid)
            return (
              <li key={f.finding_id} className="rounded-xl p-3.5 ring-1 ring-slate-200">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-navy-900 px-1 font-mono text-[10px] font-bold text-white">
                    {label}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-snug text-navy-900" title={displayFindingCode(f.finding_code)}>
                      {displayFindingDescription(f.description)}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                      {f.anatomical_location ? <span>{displayFindingDescription(f.anatomical_location)}</span> : null}
                      {typeof f.model_confidence === 'number' ? (
                        <span className="tabular-nums text-slate-600">
                          {f.anatomical_location ? '· ' : ''}
                          {t('ai.panel.confidence', { pct: (f.model_confidence * 100).toFixed(0) })}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  {firstWithImage && onFocusEvidence ? (
                    <button
                      type="button"
                      onClick={() => focus(firstWithImage, label)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-teal-700 hover:bg-teal-50"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                      {t('ai.panel.showOnImage')}
                    </button>
                  ) : null}
                </div>

                {refs.length ? (
                  <div className="ml-9 mt-3 space-y-2">
                    {refs.map((ev, i) => {
                      const origin = ev.origin || 'ai_proposed'
                      const status = ev.review_status || 'pending'
                      const accepted = reviewed(status)
                      const rejected = status === 'rejected'
                      const selected = selectedEvidenceId === ev.evidence_id
                      return (
                        <div
                          key={ev.evidence_id}
                          className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-2.5 py-2 ${
                            selected ? 'bg-teal-50 ring-1 ring-teal-300' : 'bg-slate-50'
                          }`}
                        >
                          {origin === 'vet_manual' ? (
                            <span className="text-xs font-medium text-sky-800">{t('ai.panel.vetMark')}</span>
                          ) : (
                            <>
                              <span className="text-xs text-slate-600">
                                {refs.length > 1 ? `${t('ai.panel.markN', { n: i + 1 })} · ` : ''}
                                {t('ai.panel.markQuestion')}
                              </span>
                              {onReviewEvidence ? (
                                <span className="inline-flex overflow-hidden rounded-lg ring-1 ring-inset ring-slate-300">
                                  <button
                                    type="button"
                                    aria-pressed={accepted}
                                    onClick={() => onReviewEvidence(ev.evidence_id, 'accept', true)}
                                    className={`${SEG_BTN} ${accepted ? 'bg-emerald-600 text-white' : 'bg-white text-slate-700 hover:bg-emerald-50'}`}
                                  >
                                    <Check className="h-3.5 w-3.5" aria-hidden />
                                    {t('ai.panel.markCorrect')}
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={rejected}
                                    onClick={() => onReviewEvidence(ev.evidence_id, 'reject')}
                                    className={`${SEG_BTN} border-l border-slate-300 ${rejected ? 'bg-rose-600 text-white' : 'bg-white text-slate-700 hover:bg-rose-50'}`}
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden />
                                    {t('ai.panel.markWrong')}
                                  </button>
                                </span>
                              ) : null}
                            </>
                          )}
                          {accepted && onReviewEvidence && origin === 'ai_proposed' && !canBeReportFigure(ev) ? (
                            <span className="text-xs text-slate-500">{t('ai.panel.noFigure')}</span>
                          ) : null}
                          {accepted && onReviewEvidence && origin === 'ai_proposed' && canBeReportFigure(ev) ? (
                            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
                              <input
                                type="checkbox"
                                className="h-3.5 w-3.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                                checked={Boolean(ev.include_in_report)}
                                onChange={() => onReviewEvidence(ev.evidence_id, 'set_include', !ev.include_in_report)}
                              />
                              {t('ai.panel.inPdf')}
                            </label>
                          ) : null}
                          <details className="group ml-auto text-[11px] text-slate-500">
                            <summary className="cursor-pointer list-none rounded px-1 hover:text-navy-900 marker:hidden">
                              {t('ai.panel.details')}
                            </summary>
                            <div className="mt-1.5 space-y-1.5">
                              {ev.sop_instance_uid ? (
                                <p className="font-mono">
                                  {t('ai.panel.slice')}: …{ev.sop_instance_uid.slice(-8)}
                                  {ev.bbox ? ` · ${t('ai.panel.position')}: (${ev.bbox.x_min.toFixed(0)}, ${ev.bbox.y_min.toFixed(0)})` : ''}
                                </p>
                              ) : ev.description ? (
                                <p>{ev.description}</p>
                              ) : null}
                              {canVerify && onVerifyEvidence && ev.bbox ? (
                                (ev.expert_verification_status || 'unverified') === 'verified' ? (
                                  <p className="flex flex-wrap items-center gap-1.5">
                                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-800 ring-1 ring-inset ring-indigo-200">
                                      {t('ai.panel.verified')}
                                      {ev.expert_verified_by ? ` · ${ev.expert_verified_by}` : ''}
                                    </span>
                                    <button type="button" className="underline hover:text-navy-900" onClick={() => onVerifyEvidence(ev.evidence_id, 'unverify')}>
                                      {t('ai.panel.unverify')}
                                    </button>
                                  </p>
                                ) : (
                                  <button
                                    type="button"
                                    title={t('ai.panel.trainingVerify')}
                                    className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline"
                                    onClick={() => onVerifyEvidence(ev.evidence_id, 'verify')}
                                  >
                                    <GraduationCap className="h-3.5 w-3.5" aria-hidden />
                                    {t('ai.panel.verify')}
                                  </button>
                                )
                              ) : null}
                            </div>
                          </details>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="ml-9 mt-2 text-[11px] text-slate-400">{t('ai.panel.noMark')}</p>
                )}
              </li>
            )
          })}
        </ol>
      ) : null}
    </div>
  )
}

const SEG_BTN =
  'inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-600'
