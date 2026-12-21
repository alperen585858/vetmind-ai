import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ImageOff, Info, RotateCw } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { DicomViewer } from '../../../shared/dicom/DicomViewer'
import {
  downloadCaseDicomFiles,
  fetchDemoDicomFiles,
  listCaseDicomFiles,
  type CaseDicomFileList,
} from '../../../shared/api'
import { buildDicomPreviews, sortFramesSpatially, type DicomFramePreview } from '../../../shared/lib/dicomPreview'
import { MAX_VIEWER_FRAMES } from '../../../shared/lib/dicomFolder'
import { cacheCaseDicomFiles, loadCachedCaseDicomFiles } from '../../../shared/lib/dicomCaseCache'
import type { VetCase } from '../../../shared/types'
import { isTransientStudyFailure, loadAuthoritativeCaseStudy, type CaseStudySource } from '../lib/caseStudyAuthority'
import { groupListingBySeries, type ListedSeries } from '../lib/seriesListing'

const caseStudyDeps = {
  loadCached: loadCachedCaseDicomFiles,
  fetchDemo: fetchDemoDicomFiles,
  cache: cacheCaseDicomFiles,
}

type LoadedSeries = { loadedFiles: number; frames: DicomFramePreview[] }
type SeriesView = LoadedSeries & { key: string; loading: boolean; error: string | null }

const emptySeries = (key: string): SeriesView => ({ key, frames: [], loadedFiles: 0, loading: true, error: null })

const frameSeriesKey = (f: DicomFramePreview) =>
  f.seriesInstanceUid || (f.seriesDescription ? `desc:${f.seriesDescription}` : 'default')

/** The case's imaging tab: shows only the case's own study, never local or sample files. */
export function Imaging({ c, onOpenTools }: { c: VetCase; /** Case result: only the image; this opens the tab with the tools. */ onOpenTools?: () => void }) {
  const caseKey = c.backendCaseId || c.id
  return <CaseImaging key={caseKey} c={c} caseKey={caseKey} onOpenTools={onOpenTools} />
}

function CaseImaging({ c, caseKey, onOpenTools }: { c: VetCase; caseKey: string; onOpenTools?: () => void }) {
  const { t } = useLocale()
  const [source, setSource] = useState<CaseStudySource | null>(null)
  const [frames, setFrames] = useState<DicomFramePreview[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [seriesKey, setSeriesKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [seriesBudget, setSeriesBudget] = useState(MAX_VIEWER_FRAMES)
  const [seriesAttempt, setSeriesAttempt] = useState(0)
  const [seriesView, setSeriesView] = useState<SeriesView | null>(null)
  // Backend cases: every series is listed up front and downloaded only when opened,
  // so large studies (hundreds of files) show all their series, not just the first files.
  const [listing, setListing] = useState<CaseDicomFileList['files'] | null>(null)
  const [seriesList, setSeriesList] = useState<ListedSeries[] | null>(null)
  const loadedSeries = useRef(new Map<string, LoadedSeries>())

  const onBackend = Boolean(c.fromBackend) || caseKey.startsWith('case-')
  const demoKind = c.dicomDemoKind

  const seriesOptions = useMemo(() => {
    if (seriesList) {
      return seriesList.map((s) => ({ key: s.key, label: s.label || t('cases.detail.otherFiles'), count: s.positions.length }))
    }
    const map = new Map<string, { key: string; label: string; count: number }>()
    for (const f of frames) {
      if (!f.ok) continue
      const key = frameSeriesKey(f)
      const label = f.seriesDescription || f.modality || 'Series'
      const prev = map.get(key)
      if (prev) prev.count += 1
      else map.set(key, { key, label, count: 1 })
    }
    return Array.from(map.values())
  }, [frames, seriesList, t])

  const activeSeriesKey = seriesKey && seriesOptions.some((s) => s.key === seriesKey) ? seriesKey : seriesOptions[0]?.key ?? null

  const viewFrames = useMemo(() => {
    if (!activeSeriesKey) return frames
    return frames.filter((f) => frameSeriesKey(f) === activeSeriesKey)
  }, [frames, activeSeriesKey])

  // Which study does the case have, and how is it shown (per series, or the first files)?
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    setLoading(true)
    setError(null)
    setSource(null)
    setFrames([])
    setSeriesKey(null)
    setSeriesBudget(MAX_VIEWER_FRAMES)
    setListing(null)
    setSeriesList(null)
    setSeriesView(null)
    loadedSeries.current = new Map()
    void (async () => {
      try {
        // Fetch the listing once. Its rejection is passed to the resolver, not
        // turned into an empty list or a reason to use cached bytes unconditionally.
        let listed: CaseDicomFileList | undefined
        let listError: unknown
        if (onBackend) {
          try {
            const reply = await listCaseDicomFiles(caseKey, { signal })
            listed = { ...reply, files: [...new Map(reply.files.map((f) => [f.index, f])).values()] }
          } catch (err) {
            listError = err
          }
          if (signal.aborted) return
          const groups = listed ? groupListingBySeries(listed.files) : null
          if (listed && groups?.length) {
            setSource({ kind: 'backend', files: [] })
            setListing(listed.files)
            setSeriesList(groups)
            return
          }
        }
        const next = await loadAuthoritativeCaseStudy({ caseKey, onBackend, demoKind, signal }, {
          ...caseStudyDeps,
          fetchBackend: async () => {
            if (!listed) throw listError ?? new Error('DICOM listing unavailable')
            if (!listed.files.length) return []
            const files = await downloadCaseDicomFiles(caseKey, listed.files, { signal })
            if (!signal.aborted && files.length !== listed.files.length) throw new Error(t('cases.detail.dicomLoadFailed'))
            return files
          },
        })
        if (signal.aborted) return
        const previews = next.files.length ? await buildDicomPreviews(next.files, { signal }) : []
        if (signal.aborted) return
        setSource(next)
        setFrames(previews)
        setLoading(false)
      } catch (err) {
        if (signal.aborted) return
        setSource(null)
        setFrames([])
        setError(err instanceof Error && err.message ? err.message : t('cases.detail.dicomLoadFailed'))
        setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [caseKey, onBackend, demoKind, attempt, t])

  // Cache the decoded prefix per series, not a separate copy for each budget.
  // File positions and decoded frame counts differ for multi-frame DICOM.
  const activeSeries = seriesList?.find((s) => s.key === activeSeriesKey)
  const seriesState = activeSeriesKey && seriesView?.key === activeSeriesKey ? seriesView : null
  const visibleFrames = seriesList ? seriesState?.frames ?? [] : viewFrames
  const visibleLoading = seriesList ? seriesState?.loading ?? true : loading
  const visibleError = seriesList ? seriesState?.error ?? null : error
  const moreError = Boolean(seriesList && seriesState?.loadedFiles && visibleError)

  useEffect(() => {
    if (!seriesList || !listing || !activeSeries) return
    const { key, positions } = activeSeries
    const ready = loadedSeries.current.get(key)
    const target = Math.min(seriesBudget, positions.length)
    if (ready && ready.loadedFiles >= target) {
      setSeriesView({ ...ready, key, loading: false, error: null })
      return
    }
    const ac = new AbortController()
    const previous = ready ?? emptySeries(key)
    setSeriesView({ ...previous, key, loading: true, error: null })
    void (async () => {
      try {
        const metas = positions.slice(previous.loadedFiles, target).map((p) => listing[p]!)
        const files = await downloadCaseDicomFiles(caseKey, metas, { signal: ac.signal })
        if (ac.signal.aborted) return
        if (files.length !== metas.length) throw new Error(t('cases.detail.dicomLoadFailed'))
        const previews = await buildDicomPreviews(files, { signal: ac.signal })
        if (ac.signal.aborted) return
        if (!previews.length) throw new Error(t('cases.detail.dicomLoadFailed'))
        const next: LoadedSeries = {
          loadedFiles: target,
          frames: sortFramesSpatially([...previous.frames, ...previews]),
        }
        loadedSeries.current.set(key, next)
        setSeriesView({ ...next, key, loading: false, error: null })
      } catch (err) {
        if (ac.signal.aborted) return
        // A permanent server rejection must not retain previously cached series.
        const keep = isTransientStudyFailure(err)
        if (!keep) loadedSeries.current.clear()
        setSeriesView({
          ...(keep ? previous : emptySeries(key)),
          key, loading: false,
          error: err instanceof Error && err.message ? err.message : t('cases.detail.dicomLoadFailed'),
        })
      }
    })()
    return () => ac.abort()
  }, [seriesList, listing, activeSeries, caseKey, t, seriesBudget, seriesAttempt])

  const selectSeries = (key: string) => {
    if (key === activeSeriesKey) return
    setSeriesKey(key)
    setSeriesBudget(Math.max(MAX_VIEWER_FRAMES, loadedSeries.current.get(key)?.loadedFiles ?? 0))
  }
  const loadMore = () => {
    if (!activeSeries || visibleLoading || visibleError) return
    setSeriesBudget(Math.min(activeSeries.positions.length, (seriesState?.loadedFiles ?? 0) + MAX_VIEWER_FRAMES))
  }
  const retrySeries = () => setSeriesAttempt((n) => n + 1)

  const sourceLabel = listing
    ? t('cases.detail.caseStudy', { n: listing.length })
    : !source
      ? ''
      : source.kind === 'none'
        ? t('cases.detail.noDicom')
        : source.kind === 'demoCase'
          ? t('cases.detail.sampleLabel', { kind: source.demoKind.replace(/_/g, ' ') })
          : source.kind === 'cached'
            ? t('cases.detail.uploadedStudy', { n: source.files.length })
            : t('cases.detail.caseStudy', { n: source.files.length })

  const retry = () => setAttempt((n) => n + 1)
  const warning = source && 'warning' in source ? source.warning : undefined

  const simple = Boolean(onOpenTools)

  return (
    <Card className={simple ? 'overflow-hidden' : ''}>
      <div className={simple && seriesOptions.length < 2 ? 'hidden' : `flex flex-wrap items-center gap-2 border-b border-slate-100 ${simple ? 'p-2' : 'p-4'}`}>
        <span className="mr-1 text-sm font-medium text-navy-800">{t('cases.detail.series')}</span>
        {seriesOptions.length > 0 ? (
          seriesOptions.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => selectSeries(s.key)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-inset ${
                activeSeriesKey === s.key
                  ? 'bg-navy-900 text-white ring-navy-900'
                  : 'bg-white text-navy-700 ring-slate-300 hover:bg-slate-50'
              }`}
            >
              {s.label}
              <span className="ml-1.5 text-[11px] opacity-70">{s.count}</span>
            </button>
          ))
        ) : (
          <span className="text-sm text-slate-500">{visibleLoading ? t('cases.detail.loading') : t('cases.detail.noSeries')}</span>
        )}
        {sourceLabel && (
          <span className="ml-auto text-[11px] text-slate-500" data-testid="case-study-source">
            {sourceLabel}
          </span>
        )}
      </div>

      <div className={simple ? '' : 'p-4'}>
        {warning && <div role="status" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <span>{t('cases.detail.cachedFallback')} {warning}</span>
          <Button size="sm" variant="secondary" onClick={retry}>{t('common.retry')}</Button>
        </div>}
        {!simple && activeSeries && <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span>{t('dicom.loadedFiles', { loaded: seriesState?.loadedFiles ?? 0, total: activeSeries.positions.length })}</span>
          {!visibleError && (seriesState?.loadedFiles ?? 0) < activeSeries.positions.length &&
            <Button disabled={visibleLoading} onClick={loadMore}>{t('dicom.loadMore')}</Button>}
          {moreError && <Button size="sm" variant="secondary" onClick={retrySeries}>{t('common.retry')}</Button>}
        </div>}
        {moreError && <p role="alert" className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{t('cases.detail.imageLoadFailed')}: {visibleError}</p>}
        {visibleError && !moreError ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-6 text-center">
            <AlertCircle className="h-8 w-8 text-rose-500" />
            <p className="mt-3 font-medium text-rose-900">{t('cases.detail.imageLoadFailed')}</p>
            <p className="mt-1 max-w-md text-sm text-rose-800">{visibleError}</p>
            <Button
              className="mt-4"
              size="sm"
              variant="secondary"
              icon={<RotateCw className="h-3.5 w-3.5" />}
              disabled={visibleLoading}
              onClick={seriesList ? retrySeries : retry}
            >
              {t('cases.detail.retry')}
            </Button>
          </div>
        ) : !visibleLoading && !visibleFrames.length ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-[#E3EAF0] bg-[#F4F7FA] px-6 text-center">
            <ImageOff className="h-10 w-10 text-slate-400" />
            <p className="mt-3 font-medium text-[#172B45]">{t('cases.detail.dicomNotShownYet')}</p>
            <p className="mt-1 max-w-md text-sm text-slate-500">{t('cases.detail.dicomNotShownBody')}</p>
          </div>
        ) : (
          <div className={simple ? 'h-[30vh] min-h-[220px] sm:h-[44vh] lg:h-[min(60vh,680px)]' : ''}>
            <DicomViewer frames={visibleFrames} loading={visibleLoading && !visibleFrames.length} fill={simple} simple={simple} className={simple ? '' : 'min-h-[480px] xl:min-h-[560px]'} />
          </div>
        )}

        {simple ? (
          <div className="flex items-center justify-between gap-3 px-3 py-0.5 text-xs sm:py-2 text-slate-500">
            <span className="truncate" data-testid="case-study-summary">{sourceLabel}</span>
            <button type="button" className="min-h-9 shrink-0 text-sm font-medium text-teal-700 hover:underline" onClick={onOpenTools}>
              {t('finishedCase.tools')}
            </button>
          </div>
        ) : null}
        {simple ? null : <p className="mt-4 flex items-start gap-2 rounded-lg bg-sky-50 p-3 text-sm text-sky-900 ring-1 ring-inset ring-sky-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          {t('cases.detail.viewerHelp')}
        </p>}
      </div>
    </Card>
  )
}
