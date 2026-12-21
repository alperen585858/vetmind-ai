import { useEffect, useRef, useState, type ReactNode } from 'react'
import { approverDisplay } from '../lib/reviewer'
import { speciesLabel } from '../lib/patientLabels'
import { BadgeCheck, Maximize2, Minimize2, RotateCcw, X } from 'lucide-react'
import { Logo } from './Logo'
import { useLocale } from '../shell/LocaleContext'
import { modalityLabel, regionLabel } from '../lib/displayClean'
import { ReportEvidenceFigures } from './ReportEvidenceFigures'
import { getSectionLabels } from '../demo/clinic'
import type { DicomFramePreview } from '../lib/dicomPreview'
import { fmtDate } from '../lib/format'
import type { BackendFindings, ReportSections, SectionKey, VetCase } from '../types'

/** Sections shown on the live A4 page — matches approved PDF body (+ optional ayırıcı). */
const DOC_KEYS: SectionKey[] = [
  'klinikOzet',
  'bulgular',
  'degerlendirme',
  'ayiriciTanilar',
  'oneriler',
]

function AutoTextarea({
  label,
  value,
  disabled,
  onChange,
  placeholder,
}: {
  label: string
  value: string
  disabled?: boolean
  onChange: (v: string) => void
  placeholder?: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.max(72, el.scrollHeight)}px`
  }, [value])

  return (
    <textarea
      ref={ref}
      aria-label={label}
      rows={3}
      disabled={disabled}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="w-full resize-none border-0 bg-transparent p-0 text-[14.5px] leading-[1.65] text-navy-900 outline-none placeholder:text-slate-300 focus:ring-0 disabled:cursor-not-allowed disabled:opacity-70"
    />
  )
}

export function ReportDocumentEditor({
  caseData,
  value,
  onChange,
  disabled = false,
  aiDraft,
  findings,
  frames,
  className = '',
  sectionAction,
}: {
  caseData: VetCase
  value: ReportSections
  onChange: (next: ReportSections) => void
  disabled?: boolean
  /** Sole report source for restore — real AI/backend draft, never fake skeletons. */
  aiDraft?: ReportSections | null
  findings?: BackendFindings | null
  frames?: DicomFramePreview[]
  className?: string
  /** Small control beside a section heading (e.g. the radiologist's saved phrases). */
  sectionAction?: (key: SectionKey) => ReactNode
}) {
  const deskRef = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const { t, locale } = useLocale()
  const sectionLabels = getSectionLabels(t)
  const p = caseData.patient
  const reviewStatus =
    caseData.status === 'onaylandi'
      ? `${t('status.onaylandi')}${caseData.approvedBy ? ` · ${approverDisplay(caseData)}` : ''}`
      : caseData.status === 'reddedildi'
        ? t('status.reddedildi')
        : caseData.status === 'revizyon'
          ? t('status.revizyon')
          : t(`status.${caseData.status}`)

  useEffect(() => {
    const onFs = () => {
      const active = document.fullscreenElement === deskRef.current
      setFullscreen(active)
    }
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const toggleFullscreen = async () => {
    const el = deskRef.current
    if (!el) return
    try {
      if (document.fullscreenElement === el) await document.exitFullscreen()
      else if (document.fullscreenElement) {
        await document.exitFullscreen()
        await el.requestFullscreen()
      } else await el.requestFullscreen()
    } catch {
      /* ignore — browser may block without gesture */
    }
  }

  return (
    <div className={className}>
      <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">{t('reportFigures.editHint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          {aiDraft ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange({ ...aiDraft })}
              className="inline-flex items-center gap-1.5 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 shadow-sm transition hover:bg-teal-100 disabled:cursor-not-allowed disabled:opacity-50"
              title={t('reportEditor.restoreTitle')}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              {t('reportEditor.restore')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-navy-800 shadow-sm transition hover:bg-slate-50"
            title={fullscreen ? t('reportEditor.exitFullscreenTitle') : t('reportEditor.fullscreenTitle')}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            {fullscreen ? t('reportEditor.exitFullscreen') : t('reportEditor.fullscreen')}
          </button>
        </div>
      </div>

      {/* Desk + A4 sheet */}
      <div
        ref={deskRef}
        onDoubleClick={(e) => {
          const t = e.target as HTMLElement
          if (t.closest('textarea, input, select, button, a, label')) return
          void toggleFullscreen()
        }}
        className={`rounded-xl bg-slate-200/70 p-3 sm:p-5 print:bg-transparent print:p-0 ${
          fullscreen ? 'flex h-full flex-col overflow-y-auto p-6 sm:p-8' : ''
        }`}
      >
        {fullscreen && (
          <div className="no-print sticky top-0 z-10 mb-4 flex items-center justify-between gap-2 rounded-lg bg-navy-950/90 px-3 py-2 text-white backdrop-blur">
            <p className="text-xs font-medium text-sky-100">{t('reports.doc.fullscreenHint')}</p>
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2.5 py-1 text-xs font-medium hover:bg-white/20"
            >
              <X className="h-3.5 w-3.5" />
              {t('common.close')}
            </button>
          </div>
        )}
        <article
          className="mx-auto w-full max-w-[210mm] origin-top bg-white text-navy-900 shadow-[0_12px_40px_rgba(15,23,42,0.18)] ring-1 ring-slate-300/60 print:max-w-none print:shadow-none print:ring-0"
          style={{ minHeight: '297mm' }}
        >
          <header className="flex flex-col gap-4 border-b-4 border-teal-600 px-8 py-6 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <Logo />
            </div>
            <div className="text-left text-sm sm:text-right">
              <p className="text-lg font-semibold text-navy-900">{t('reportEditor.title')}</p>
              <p className="text-slate-500">
                {t('reportEditor.reportNo')}{' '}
                <span className="font-mono font-medium text-navy-800">{caseData.reportNo ?? t('reportEditor.reportNoPending')}</span>
              </p>
              <p className="text-slate-500">
                {t('reportEditor.caseNo')} <span className="font-mono">{caseData.no}</span>
              </p>
            </div>
          </header>

          <section className="grid gap-6 border-b border-slate-100 px-8 py-5 text-sm sm:grid-cols-2">
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t('reportEditor.patientInfo')}
              </p>
              <dl className="space-y-1">
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.name')}</dt>
                  <dd className="font-medium text-navy-900">{p.name}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.speciesBreed')}</dt>
                  <dd className="text-navy-900">
                    {speciesLabel(p.species, t)} · {p.breed || '—'}
                  </dd>
                </div>
                {!caseData.fromBackend && (
                  <>
                    <div className="flex gap-2">
                      <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.ageWeight')}</dt>
                      <dd className="text-navy-900">
                        {t('reportEditor.ageWeightValue', { age: p.age, weight: p.weight })}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.owner')}</dt>
                      <dd className="text-navy-900">{p.ownerName}</dd>
                    </div>
                  </>
                )}
              </dl>
            </div>
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t('reportEditor.studyClinic')}
              </p>
              <dl className="space-y-1">
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.clinic')}</dt>
                  <dd className="text-navy-900">{caseData.clinic || '—'}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.modality')}</dt>
                  <dd className="text-navy-900">{modalityLabel(t, caseData.modality) || '—'}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.region')}</dt>
                  <dd className="text-navy-900">{regionLabel(t, caseData.anatomicalRegion) || '—'}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.submitted')}</dt>
                  <dd className="text-navy-900">{fmtDate(caseData.createdAt, locale)}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-28 shrink-0 text-slate-500">{t('reportEditor.review')}</dt>
                  <dd className="text-navy-900">{reviewStatus}</dd>
                </div>
              </dl>
            </div>
          </section>

          <section className="space-y-7 px-8 py-6">
            {DOC_KEYS.map((key) => (
              <div key={key} className="group">
                <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-100 pb-1">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-teal-700">{sectionLabels[key]}</h3>
                  {!disabled && sectionAction ? sectionAction(key) : null}
                </div>
                <div
                  className={`rounded-sm transition ${
                    disabled
                      ? ''
                      : 'ring-0 focus-within:bg-teal-50/30 focus-within:ring-1 focus-within:ring-teal-200'
                  }`}
                >
                  <AutoTextarea
                    label={sectionLabels[key]}
                    value={value[key] ?? ''}
                    disabled={disabled}
                    placeholder={
                      key === 'ayiriciTanilar'
                        ? t('reportEditor.optionalPlaceholder')
                        : t('reportEditor.sectionPlaceholder')
                    }
                    onChange={(v) => onChange({ ...value, [key]: v })}
                  />
                </div>
              </div>
            ))}
          </section>

          <ReportEvidenceFigures
            caseId={caseData.backendCaseId || caseData.id}
            findings={findings ?? caseData.backendFindings}
            frames={frames}
          />

          <footer className="mt-auto border-t border-slate-200 bg-slate-50/70 px-8 py-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex items-start gap-3">
                <BadgeCheck className="h-8 w-8 text-emerald-600/80" />
                <div className="text-sm">
                  <p className="text-slate-500">{t('reportEditor.approver')}</p>
                  <p className="font-semibold text-navy-900">
                    {approverDisplay(caseData, caseData.approvedBy || caseData.backendDraft?.reviewed_by) || '—'}
                  </p>
                </div>
              </div>
              <div className="text-sm sm:text-right">
                <p className="text-slate-500">{t('reportEditor.approvalDate')}</p>
                <p className="font-semibold text-navy-900">
                  {caseData.approvedAt ? fmtDate(caseData.approvedAt, locale) : t('reports.doc.afterApproval')}
                </p>
              </div>
            </div>
            <p className="mt-5 border-t border-slate-200/80 pt-4 text-[10px] font-medium text-slate-500">
              {t('reportEditor.partner')}
            </p>
          </footer>
        </article>
      </div>
    </div>
  )
}
