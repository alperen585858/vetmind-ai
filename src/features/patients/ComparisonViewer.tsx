import { useCallback, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Loader2, Ruler, X } from 'lucide-react'
import { DicomViewer } from '../../shared/dicom/DicomViewer'
import { measureDelta, sameView, type ViewSyncState } from '../../shared/dicom/viewerSync'
import { useLocale } from '../../shared/shell/LocaleContext'
import { useApp } from '../../shared/shell/AppContext'
import { useCaseMarks } from '../../shared/hooks/useCaseMarks'
import { marksAsNotches } from '../../shared/lib/viewerMarks'
import { modalityLabel, regionLabel } from '../../shared/lib/displayClean'
import type { BackendPriorStudy } from '../../shared/types'
import { relativeAge, studyDate, studyDayRelation } from '../../shared/lib/patientLib'
import { useCaseFrames, type CaseFramesState } from './useCaseFrames'

type Side = 'current' | 'prior'
const other = (side: Side): Side => (side === 'current' ? 'prior' : 'current')

/**
 * Issue #108: the case being read (left) next to an earlier study of the same patient
 * (right). Slice position, zoom and pan follow each other while "sync" is on; window/level
 * only when its own toggle is on, since two studies may not share an intensity scale.
 */
type ComparisonProps = {
  currentCaseId: string
  /** Date of the case being read (DICOM study date or creation date). */
  currentDate: Date
  prior: BackendPriorStudy
  onClose: () => void
}

export function ComparisonViewer(props: ComparisonProps) {
  // A comparison belongs to the pair, not to the surrounding history panel.
  return <ComparisonPair key={JSON.stringify([props.currentCaseId, props.prior.case_id])} {...props} />
}

function ComparisonPair({ currentCaseId, currentDate, prior, onClose }: ComparisonProps) {
  const { t, locale } = useLocale()
  const current = useCaseFrames(currentCaseId)
  const previous = useCaseFrames(prior.case_id)
  // Kept measurements are the radiologists' (#347): shown here, never changed (#411).
  const { role } = useApp()
  const reads = role === 'expert' || role === 'admin'
  const currentMarks = useCaseMarks(reads ? currentCaseId : null)
  const priorMarks = useCaseMarks(reads ? prior.case_id : null)
  const [sync, setSync] = useState(true)
  const [syncWindow, setSyncWindow] = useState(false)
  const [target, setTarget] = useState<Record<Side, ViewSyncState | null>>({ current: null, prior: null })
  const last = useRef<Partial<Record<Side, ViewSyncState>>>({})
  const [mm, setMm] = useState<Record<Side, number | null>>({ current: null, prior: null })

  const onViewChange = useCallback(
    (from: Side, view: ViewSyncState) => {
      last.current[from] = view
      if (!sync) return
      const to = other(from)
      const own = last.current[to]
      if (!own) return
      const next: ViewSyncState = syncWindow ? view : { ...view, wc: own.wc, ww: own.ww }
      if (sameView(next, own)) return
      setTarget((prev) => ({ ...prev, [to]: next }))
    },
    [sync, syncWindow],
  )

  const priorDate = studyDate(prior)
  const age = relativeAge(priorDate, currentDate)
  const relation = studyDayRelation(priorDate, currentDate)
  const timeLabel = relation === 'earlier' ? t(`patients.ago.${age.unit}`, { n: age.value }) : t(relation === 'same' ? 'patients.sameDay' : 'patients.later')
  const dateFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { dateStyle: 'medium', timeZone: 'UTC' })
  const delta = measureDelta(mm.current, mm.prior)

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-soft" aria-label={t('patients.compareTitle')}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ArrowLeftRight className="h-5 w-5 text-vet-turquoise" />
        <h3 className="flex-1 text-base font-semibold text-navy-900">{t('patients.compareTitle')}</h3>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} />
          {t('patients.syncScroll')}
        </label>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={syncWindow} disabled={!sync} onChange={(e) => setSyncWindow(e.target.checked)} />
          {t('patients.syncWindow')}
        </label>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-slate-600 hover:bg-slate-100"
        >
          <X className="h-4 w-4" /> {t('patients.compareClose')}
        </button>
      </div>

      {delta && (
        <p className="mb-3 inline-flex items-center gap-2 rounded-lg bg-teal-50 px-3 py-1.5 text-sm text-teal-900" role="status">
          <Ruler className="h-4 w-4" />
          {t('patients.measureDelta', { delta })}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title={t('patients.compareCurrent')}
          subtitle={dateFmt.format(currentDate)}
          state={current}
          kept={currentMarks}
          syncView={target.current}
          onViewChange={(v) => onViewChange('current', v)}
          onMeasureMm={(v) => setMm((m) => ({ ...m, current: v }))}
        />
        <Panel
          title={t('patients.comparePrior')}
          subtitle={`${dateFmt.format(priorDate)} · ${timeLabel} · ${modalityLabel(t, prior.modality)} · ${regionLabel(t, prior.anatomical_region)}`}
          state={previous}
          kept={priorMarks}
          syncView={target.prior}
          onViewChange={(v) => onViewChange('prior', v)}
          onMeasureMm={(v) => setMm((m) => ({ ...m, prior: v }))}
        />
      </div>
    </section>
  )
}

function Panel({
  title,
  subtitle,
  state,
  kept,
  syncView,
  onViewChange,
  onMeasureMm,
}: {
  title: string
  subtitle: string
  state: CaseFramesState
  kept: ReturnType<typeof useCaseMarks>
  syncView: ViewSyncState | null
  onViewChange: (v: ViewSyncState) => void
  onMeasureMm: (mm: number | null) => void
}) {
  const { t } = useLocale()
  const notches = useMemo(() => marksAsNotches(kept.marks, (m) => m.label || t(`viewerMarks.kind.${m.kind}`)), [kept.marks, t])
  return (
    <div className="min-w-0">
      <p className="text-sm font-semibold text-navy-900">{title}</p>
      <p className="mb-2 truncate text-xs text-slate-500">{subtitle}</p>
      {state.error && (
        <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
          {t('patients.compareLoadFailed')}{' '}
          <button type="button" className="font-semibold underline" onClick={state.retry}>
            {t('common.retry')}
          </button>
        </p>
      )}
      {state.loading && !state.frames.length ? (
        <div className="flex h-64 items-center justify-center rounded-lg bg-slate-50 text-sm text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('common.loading')}
        </div>
      ) : state.error && !state.frames.length ? null : state.empty ? (
        <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-sm text-slate-500">{t('patients.compareNoImages')}</p>
      ) : (
        <>
          <DicomViewer
            frames={state.frames}
            syncView={syncView}
            syncSliceCount={state.frames.length === state.loadedFiles ? state.total ?? undefined : undefined}
            onViewChange={onViewChange}
            onMeasureMm={onMeasureMm}
            marks={kept.marks}
            sliceMarks={notches}
          />
          {kept.failure ? (
            <p role="alert" className="mt-2 text-xs text-rose-700">
              {t('viewerMarks.loadFailed')}{' '}
              <button type="button" className="font-semibold underline" onClick={kept.reload}>
                {t('common.retry')}
              </button>
            </p>
          ) : kept.marks.length ? (
            <p className="mt-2 text-xs text-slate-500">{t('patients.compareMarks', { count: kept.marks.length })}</p>
          ) : null}
          {/* Large studies load in parts: say how much is here and offer the rest (#292). */}
          {state.moreError && <p role="alert" className="mt-2 text-xs text-rose-700">{t('patients.compareLoadFailed')}</p>}
          {state.total !== null && state.total > state.loadedFiles && (
            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-600">
              <span>{t('patients.compareSlicesLoaded', { loaded: String(state.loadedFiles), total: String(state.total) })}</span>
              <button
                type="button"
                disabled={state.loadingMore}
                onClick={state.loadMore}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-teal-700 hover:bg-teal-50 disabled:opacity-50"
              >
                {state.loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {t(state.moreError ? 'common.retry' : 'dicom.loadMore')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
