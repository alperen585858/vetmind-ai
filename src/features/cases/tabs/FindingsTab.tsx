import { useState } from 'react'
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  FileText,
  Info,
  ListChecks,
  Loader2,
  Settings2,
  Stethoscope,
  XCircle,
} from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { SeverityBadge } from '../../../shared/ui/StatusBadge'
import { Citations } from '../../../shared/ui/CitationChip'
import { EmptyState } from '../../../shared/ui/EmptyState'
import { fmtDate } from '../../../shared/lib/format'
import { displayFindingDescription } from '../../../shared/lib/displayClean'
import { assessmentSeverityForFinding, isTechnicalFindingCode, normalizeFindingCode } from '../../../shared/api'
import { CitedText } from '../../../shared/ui/CitedText'
import type { SystematicReviewStatus, ValidationItem, VetCase } from '../../../shared/types'

const REVIEW_STYLE: Record<SystematicReviewStatus, string> = {
  abnormality_suspected: 'bg-rose-100 text-rose-800',
  no_abnormality_seen: 'bg-emerald-50 text-emerald-800',
  not_assessable: 'bg-amber-50 text-amber-800',
  not_in_view: 'bg-slate-100 text-slate-500',
}

const FINDING_STATUSES = new Set(['suspected', 'possible', 'uncertain', 'not_assessed'])

/** #75: "suspected" -> "şüpheli" / "suspected" by locale; unknown values pass through. */
export function findingStatusLabel(t: (k: string) => string, status?: string | null): string {
  if (!status) return ''
  return FINDING_STATUSES.has(status) ? t(`cases.detail.findingStatus.${status}`) : status
}

const LIKELIHOOD_STYLE = {
  high: 'bg-teal-100 text-teal-800',
  moderate: 'bg-sky-100 text-sky-800',
  low: 'bg-slate-100 text-slate-600',
} as const

function ValidationBox({ v }: { v: ValidationItem }) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const meta = {
    ok: { cls: 'border-emerald-200 bg-emerald-50 text-emerald-900', icon: <CheckCircle2 className="h-4 w-4 text-emerald-600" />, label: t('cases.detail.valOk') },
    missing: { cls: 'border-amber-200 bg-amber-50 text-amber-900', icon: <AlertTriangle className="h-4 w-4 text-amber-600" />, label: t('cases.detail.valMissing') },
    unsupported: { cls: 'border-rose-200 bg-rose-50 text-rose-900', icon: <XCircle className="h-4 w-4 text-rose-600" />, label: t('cases.detail.valUnsupported') },
    note: { cls: 'border-slate-200 bg-slate-50 text-slate-800', icon: <Info className="h-4 w-4 text-slate-500" />, label: t('cases.detail.valNote') },
  }[v.kind]
  return (
    <div className={`rounded-lg border ${meta.cls}`}>
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-3 p-3 text-left">
        <span className="mt-0.5">{meta.icon}</span>
        <span className="flex-1">
          <span className="block text-[11px] font-semibold uppercase tracking-wide opacity-70">{meta.label}</span>
          <span className="block text-sm font-medium">{v.text}</span>
        </span>
        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 opacity-60 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="border-t border-current/10 px-3 pb-3 pl-10 pt-2 text-sm opacity-90">
          {v.detail} <Citations ids={v.citations} />
        </div>
      )}
    </div>
  )
}

export function AssessmentView({ c }: { c: VetCase }) {
  const { t, locale } = useLocale()
  const { role } = useApp()
  const ai = c.ai
  if (!ai && (role === 'vet' || role === 'clinic_owner') && c.status !== 'taslak') {
    // AI findings reach the referring side only behind an approved report (server rule).
    return (
      <Card>
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title={t('cases.detail.awaitingSpecialist')}
          text={t('cases.detail.awaitingSpecialistBody')}
        />
      </Card>
    )
  }
  if (!ai) {
    return (
      <Card>
        <EmptyState
          icon={c.status === 'taslak' ? <FileText className="h-6 w-6" /> : <Loader2 className="h-6 w-6 animate-spin" />}
          title={c.status === 'taslak' ? t('cases.detail.noAiYet') : t('cases.detail.aiRunning')}
          text={c.status === 'taslak' ? t('cases.detail.noAiYetBody') : t('cases.detail.aiRunningBody')}
        />
      </Card>
    )
  }
  const notes = ai.technicalNotes ?? []
  const hasCoverage = Boolean(c.backendFindings?.analysis_coverage || c.backendFindings?.processing_metadata?.frames_detected)
  const hasConflicts = (c.backendFindings?.potential_conflicts?.length ?? 0) > 0
  return (
    <div className="space-y-5">
      {c.backendFindings && (
        <Card>
          <CardHeader title={t('cases.detail.structuredFindings')} icon={<Brain className="h-5 w-5" />} />
          <div className="space-y-3 p-5 text-sm text-navy-800">
            {c.backendFindings.findings.length === 0 ? (
              <p>{t('cases.detail.noFindingsReturned')}</p>
            ) : (
              <ul className="space-y-2">
                {c.backendFindings.findings.map((f) => (
                  <li key={f.finding_id} className="rounded-lg border border-slate-200 p-3" data-testid="finding-card">
                    <div className="flex flex-wrap items-start gap-2">
                      <SeverityBadge severity={assessmentSeverityForFinding(normalizeFindingCode(f.finding_code), f.finding_status)} />
                      <p className="min-w-0 flex-1 font-medium text-navy-900">{displayFindingDescription(f.description)}</p>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {[displayFindingDescription(f.anatomical_location), findingStatusLabel(t, f.finding_status)].filter(Boolean).join(' · ')}
                    </p>
                    {(f.evidence_references?.length ?? 0) > 0 && (
                      <p className="mt-1 text-[11px] text-violet-800">
                        {t('cases.detail.evidenceMarked', { n: f.evidence_references!.length })}
                      </p>
                    )}
                    {f.uncertainty_note ? (
                      <p className="mt-1 text-[11px] text-amber-800">{t('cases.detail.uncertaintyLabel')} {f.uncertainty_note}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {c.backendFindings.analysis_coverage?.limited_sampling && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span className="mr-2 rounded-full bg-amber-100 px-2 py-0.5 font-semibold">{t('cases.detail.limitedSampling')}</span>
                {c.backendFindings.analysis_coverage.limited_sampling_reason}
              </p>
            )}
            {(c.backendFindings.systematic_review?.length ?? 0) > 0 && (
              <div className="rounded-lg border border-slate-200 p-3" data-testid="systematic-review">
                <p className="flex items-center gap-2 font-semibold text-navy-900">
                  <ListChecks className="h-4 w-4" /> {t('cases.detail.systematicReview')}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">{t('cases.detail.systematicReviewSub')}</p>
                <ul className="mt-2 divide-y divide-slate-100 text-xs">
                  {c.backendFindings.systematic_review!.map((it, i) => (
                    <li key={`${it.region}-${i}`} className="flex flex-wrap items-start gap-2 py-1.5">
                      <span className="min-w-[10rem] flex-1 font-medium text-navy-800">{it.region}</span>
                      <span className={`rounded-full px-2 py-0.5 font-semibold ${REVIEW_STYLE[it.status] ?? ''}`}>
                        {t(`cases.detail.review.${it.status}`)}
                      </span>
                      {(it.note || it.evidence_locus) && (
                        <span className="basis-full text-slate-600">
                          {it.note}
                          {it.evidence_locus ? (
                            <span className="ml-1 font-mono text-[11px] text-violet-800">({it.evidence_locus})</span>
                          ) : null}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}
      {!c.backendFindings && ai.findings.length > 0 && (
        <Card>
          <CardHeader title={t('cases.detail.structuredFindings')} icon={<Brain className="h-5 w-5" />} />
          <ul className="space-y-2 p-5">
            {ai.findings.map((f, i) => (
              <li key={i} className="flex items-start gap-2 rounded-lg border border-slate-200 p-3" data-testid="finding-card">
                <SeverityBadge severity={f.severity} />
                <p className="flex-1 text-sm text-navy-800">{f.text} <Citations ids={f.citations} /></p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="grid gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <Card>
            <CardHeader
              title={t('cases.detail.differentials')}
              subtitle={`${t('cases.detail.differentialsSub')} · ${ai.model} · ${fmtDate(ai.generatedAt, locale)}`}
              icon={<Stethoscope className="h-5 w-5" />}
            />
            {!ai.differentials.length && (
              <p className="px-5 py-4 text-sm text-slate-500">
                {(c.backendFindings?.findings.length ?? 0) > 0 &&
                c.backendFindings!.findings.every((f) => isTechnicalFindingCode(f.finding_code))
                  ? t('cases.detail.noDifferentialsNoActionable')
                  : t('cases.detail.noDifferentials')}
              </p>
            )}
            <div className="divide-y divide-slate-100">
              {ai.differentials.map((d, i) => (
                <div key={i} className="px-5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {d.likelihood ? (
                      <>
                        <div className="flex flex-wrap items-center gap-1 font-semibold text-navy-900">
                          {i + 1}. {d.name}
                          {d.aliases?.length ? (
                            <CitedText
                              text={`[${d.aliases.join(', ')}]`}
                              citationMap={c.backendDraft?.citation_map}
                              sources={c.backendDraft?.rag_citations}
                              findings={c.backendFindings?.findings}
                              className="inline text-sm font-normal"
                            />
                          ) : null}
                        </div>
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${LIKELIHOOD_STYLE[d.likelihood]}`}>
                          {t(`cases.detail.likelihood.${d.likelihood}`)}
                        </span>
                      </>
                    ) : (
                      <>
                        <p className="font-semibold text-navy-900">{i + 1}. {d.name} <Citations ids={d.citations} /></p>
                        <span className="font-mono text-sm font-semibold text-navy-700">%{d.probability}</span>
                      </>
                    )}
                  </div>
                  {!d.likelihood && (
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                      <div className={`h-full rounded-full ${d.probability >= 50 ? 'bg-teal-500' : d.probability >= 20 ? 'bg-sky-400' : 'bg-slate-400'}`} style={{ width: `${d.probability}%` }} />
                    </div>
                  )}
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-700">{t('cases.detail.supporting')}</p>
                      <ul className="space-y-1 text-sm text-navy-800">
                        {d.pro.length ? d.pro.map((x, j) => <li key={j} className="flex gap-2"><span className="text-emerald-500">+</span>{x}</li>) : <li className="italic text-slate-400">{t('cases.detail.none')}</li>}
                      </ul>
                    </div>
                    <div>
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-rose-700">{t('cases.detail.against')}</p>
                      <ul className="space-y-1 text-sm text-navy-800">
                        {d.con.length ? d.con.map((x, j) => <li key={j} className="flex gap-2"><span className="text-rose-500">−</span>{x}</li>) : <li className="italic text-slate-400">{t('cases.detail.none')}</li>}
                      </ul>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          {(() => {
            const validation = ai.validation.filter(
              (v) =>
                !/SENTETİK|klinik doğrulan|tıbbi görüntü|radyolog incelemesi|AI ön değerlendirme|Pipeline uyarısı/i.test(
                  `${v.text} ${v.detail}`,
                ),
            )
            if (!validation.length) return null
            return (
              <Card>
                <CardHeader title={t('cases.detail.validationReport')} subtitle={t('cases.detail.validationReportSub')} icon={<CheckCircle2 className="h-5 w-5" />} />
                <div className="flex gap-2 px-5 pt-4 text-xs">
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-700">{t('cases.detail.validatedCount', { n: validation.filter((v) => v.kind === 'ok').length })}</span>
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">{t('cases.detail.missingCount', { n: validation.filter((v) => v.kind === 'missing').length })}</span>
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 font-semibold text-rose-700">{t('cases.detail.unsupportedCount', { n: validation.filter((v) => v.kind === 'unsupported').length })}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-600">{t('cases.detail.noteCount', { n: validation.filter((v) => v.kind === 'note').length })}</span>
                </div>
                <div className="space-y-2.5 p-5">
                  {validation.map((v, i) => (
                    <ValidationBox key={i} v={v} />
                  ))}
                </div>
              </Card>
            )
          })()}
        </div>
      </div>
      {(notes.length > 0 || hasCoverage || hasConflicts) && (
        // #75: technical output (pipeline notes, coverage, conflicts) is kept but folded away.
        <details className="group rounded-xl border border-slate-200 bg-white" data-testid="ai-technical-details">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm font-semibold text-navy-900 marker:hidden">
            <Settings2 className="h-4 w-4 text-slate-500" />
            {t('cases.detail.technicalDetails')}
            <ChevronDown className="ml-auto h-4 w-4 text-slate-500 transition group-open:rotate-180" />
          </summary>
          <div className="space-y-3 border-t border-slate-100 p-5 text-sm text-navy-800">
            {notes.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-navy-900">{t('cases.detail.pipelineNotes')}</p>
                <ul className="mt-1 space-y-1 font-mono text-[11px] text-slate-600">
                  {notes.map((n, i) => (
                    <li key={i} className="break-words">{n}</li>
                  ))}
                </ul>
              </div>
            )}
            {(c.backendFindings!.analysis_coverage || c.backendFindings!.processing_metadata?.frames_detected) && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                <p className="font-semibold text-navy-900">{t('cases.detail.analysisCoverage')}</p>
                {(() => {
                  const cov = c.backendFindings!.analysis_coverage
                  const meta = c.backendFindings!.processing_metadata
                  const scope = cov?.analysis_scope ?? meta?.analysis_scope ?? '—'
                  const detected = cov?.frames_detected ?? Number(meta?.frames_detected || 0)
                  const decoded =
                    cov?.frames_decoded ?? Number(meta?.frames_decoded || 0)
                  const visual = cov?.frames_visually_analyzed ?? Number(meta?.frames_visually_analyzed || meta?.images_sent || 0)
                  const files = cov?.dicom_files_total ?? Number(meta?.dicom_files_total || meta?.study_dicom_instances || 0)
                  const series = cov?.series_total ?? Number(meta?.series_total || 0)
                  const seriesOk = cov?.series_analyzed ?? Number(meta?.series_analyzed || 0)
                  const skipped = cov?.frames_skipped ?? Number(meta?.frames_skipped || 0)
                  const undec = cov?.dicom_files_undecodable ?? Number(meta?.dicom_files_undecodable || 0)
                  const complete = cov?.analysis_complete ?? meta?.analysis_complete === 'true'
                  const limited = cov?.limited_sampling ?? meta?.limited_sampling === 'true'
                  const metadataOnly =
                    detected > 0 && visual <= 0
                      ? true
                      : meta?.metadata_only === 'true'
                  return (
                    <>
                      <p className="mt-1">
                        {t('cases.detail.coverageScope')} <span className="font-mono font-semibold">{scope}</span>
                        {` (${t(
                          complete
                            ? limited
                              ? 'cases.detail.coverageLimited'
                              : 'cases.detail.coverageComplete'
                            : 'cases.detail.coveragePartial',
                        )})`}
                      </p>
                      <p className="mt-1">
                        {t('cases.detail.coverageCounts', { files, seriesOk, series, detected, decoded, visual, skipped })}
                        {undec ? t('cases.detail.coverageUndecodable', { n: undec }) : ''}
                      </p>
                      {metadataOnly && (
                        <p className="mt-1 text-amber-800">
                          {t('cases.detail.coverageMetadataOnly')}
                        </p>
                      )}
                      {(cov?.series?.length || 0) > 0 && (
                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto font-mono text-[11px]">
                          {cov!.series!.map((s, i) => (
                            <li key={s.series_instance_uid || i}>
                              {(s.series_description || s.series_instance_uid || t('cases.detail.coverageSeriesFallback')).slice(0, 48)}
                              {s.is_localizer ? ' [loc]' : ''}
                              {t('cases.detail.coverageSeriesRow', {
                                detected: s.frames_detected,
                                decoded: s.frames_decoded ?? 0,
                                visual: s.frames_visually_analyzed,
                              })}
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )
                })()}
              </div>
            )}
            {(c.backendFindings!.potential_conflicts?.length ?? 0) > 0 && (
              <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-950">
                <p className="font-semibold">{t('cases.detail.potentialConflicts')}</p>
                <ul className="mt-2 space-y-2">
                  {c.backendFindings!.potential_conflicts!.map((pc) => (
                    <li key={pc.conflict_id} className="text-xs">
                      <span className="font-mono font-semibold">{pc.conflict_id}</span>
                      {(pc.reason_codes?.length ?? 0) > 0 && (
                        <span className="ml-2 text-rose-800">[{pc.reason_codes!.join(', ')}]</span>
                      )}
                      {pc.group_key ? (
                        <span className="ml-2 font-mono text-rose-700/80">group={pc.group_key}</span>
                      ) : null}
                      <p className="mt-0.5 text-rose-900/90">{pc.reason}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  )
}
