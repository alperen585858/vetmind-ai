import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ImageOff, Info, RotateCw } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { DicomViewer } from '../../../shared/dicom/DicomViewer'
import {
  downloadCaseDicomFiles,
  fetchCaseDicomFiles,
  fetchDemoDicomFiles,
  listCaseDicomFiles,
  type CaseDicomFileList,
} from '../../../shared/api'
import { buildDicomPreviews, type DicomFramePreview } from '../../../shared/lib/dicomPreview'
import { MAX_VIEWER_FRAMES } from '../../../shared/lib/dicomFolder'
import { cacheCaseDicomFiles, loadCachedCaseDicomFiles } from '../../../shared/lib/dicomCaseCache'
import type { VetCase } from '../../../shared/types'
import { loadCaseStudy, type CaseStudySource } from '../lib/caseStudy'
import { groupListingBySeries, type ListedSeries } from '../lib/seriesListing'

const caseStudyDeps = {
  loadCached: loadCachedCaseDicomFiles,
  fetchBackend: (caseKey: string) => fetchCaseDicomFiles(caseKey, Number.MAX_SAFE_INTEGER),
  fetchDemo: fetchDemoDicomFiles,
  cache: cacheCaseDicomFiles,
}

const frameSeriesKey = (f: DicomFramePreview) =>
  f.seriesInstanceUid || (f.seriesDescription ? `desc:${f.seriesDescription}` : 'default')

/** The case's imaging tab: shows only the case's own study, never local or sample files. */
export function Imaging({ c, onOpenTools }: { c: VetCase; /** Case result: only the image; this opens the tab with the tools. */ onOpenTools?: () => void }) {
  const { t } = useLocale()
  const [source, setSource] = useState<CaseStudySource | null>(null)
  const [frames, setFrames] = useState<DicomFramePreview[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [seriesKey, setSeriesKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [seriesBudget, setSeriesBudget] = useState(MAX_VIEWER_FRAMES)
  // Backend cases: every series is listed up front and downloaded only when opened,
  // so large studies (hundreds of files) show all their series, not just the first files.
  const [listing, setListing] = useState<CaseDicomFileList['files'] | null>(null)
  const [seriesList, setSeriesList] = useState<ListedSeries[] | null>(null)
  const loadedSeries = useRef(new Map<string, DicomFramePreview[]>())

  const caseKey = c.backendCaseId || c.id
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
    if (seriesList || !activeSeriesKey) return frames
    return frames.filter((f) => frameSeriesKey(f) === activeSeriesKey)
  }, [frames, activeSeriesKey, seriesList])

  // Which study does the case have, and how is it shown (per series, or the first files)?
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setFrames([])
    setSeriesKey(null)
    setSeriesBudget(MAX_VIEWER_FRAMES)
    setListing(null)
    setSeriesList(null)
    loadedSeries.current = new Map()
    void (async () => {
      try {
        if (onBackend) {
          const listed = await listCaseDicomFiles(caseKey).catch(() => null)
          if (cancelled) return
          const groups = listed ? groupListingBySeries(listed.files) : null
          if (listed && groups?.length) {
            setSource({ kind: 'backend', files: [] })
            setListing(listed.files)
            setSeriesList(groups)
            return // the series effect downloads the open series
          }
        }
        const next = await loadCaseStudy({ caseKey, onBackend, demoKind }, caseStudyDeps)
        if (cancelled) return
        const capped = next.files
        const previews = capped.length ? await buildDicomPreviews(capped) : []
        if (cancelled) return
        setSource({ ...next, files: capped } as CaseStudySource)
        setFrames(previews)
        setLoading(false)
      } catch (err) {
        if (cancelled) return
        setSource(null)
        setFrames([])
        setError(err instanceof Error && err.message ? err.message : t('cases.detail.dicomLoadFailed'))
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [caseKey, onBackend, demoKind, attempt, t])

  // Per-series mode: download the open series once, then keep it for switching back.
  useEffect(() => {
    if (!seriesList || !listing || !activeSeriesKey) return
    const series = seriesList.find((s) => s.key === activeSeriesKey)
    if (!series) return
    const cacheKey = `${series.key}:${seriesBudget}`
    const ready = loadedSeries.current.get(cacheKey)
    if (ready) {
      setError(null)
      setFrames(ready)
      setLoading(false)
      return
    }
    const ac = new AbortController()
    setLoading(true)
    setError(null)
    setFrames([])
    void (async () => {
      try {
        const metas = series.positions.slice(0, seriesBudget).map((p) => listing[p]!)
        const files = await downloadCaseDicomFiles(caseKey, metas, { signal: ac.signal })
        if (ac.signal.aborted) return
        const previews = await buildDicomPreviews(files, { signal: ac.signal })
        if (ac.signal.aborted) return
        loadedSeries.current.set(cacheKey, previews)
        setFrames(previews)
      } catch (err) {
        if (ac.signal.aborted) return
        setError(err instanceof Error && err.message ? err.message : t('cases.detail.dicomLoadFailed'))
      } finally {
        if (!ac.signal.aborted) setLoading(false)
      }
    })()
    return () => ac.abort()
  }, [seriesList, listing, activeSeriesKey, caseKey, t, seriesBudget])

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
              onClick={() => { setSeriesKey(s.key); setSeriesBudget(MAX_VIEWER_FRAMES) }}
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
          <span className="text-sm text-slate-500">{loading ? t('cases.detail.loading') : t('cases.detail.noSeries')}</span>
        )}
        {sourceLabel && (
          <span className="ml-auto text-[11px] text-slate-500" data-testid="case-study-source">
            {sourceLabel}
          </span>
        )}
      </div>

      <div className={simple ? '' : 'p-4'}>
        {!simple && seriesList && activeSeriesKey && (() => {
          const total = seriesList.find((s) => s.key === activeSeriesKey)?.positions.length ?? 0
          return <div className="mb-3 flex items-center gap-3 text-sm">
            <span>{t('dicom.loadedFiles', { loaded: loading ? 0 : Math.min(seriesBudget, total), total })}</span>
            {seriesBudget < total && <Button disabled={loading} onClick={() => setSeriesBudget((n) => n + MAX_VIEWER_FRAMES)}>{t('dicom.loadMore')}</Button>}
          </div>
        })()}
        {error ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-6 text-center">
            <AlertCircle className="h-8 w-8 text-rose-500" />
            <p className="mt-3 font-medium text-rose-900">{t('cases.detail.imageLoadFailed')}</p>
            <p className="mt-1 max-w-md text-sm text-rose-800">{error}</p>
            <Button
              className="mt-4"
              size="sm"
              variant="secondary"
              icon={<RotateCw className="h-3.5 w-3.5" />}
              disabled={loading}
              onClick={retry}
            >
              {t('cases.detail.retry')}
            </Button>
          </div>
        ) : !loading && !frames.length ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-[#E3EAF0] bg-[#F4F7FA] px-6 text-center">
            <ImageOff className="h-10 w-10 text-slate-400" />
            <p className="mt-3 font-medium text-[#172B45]">{t('cases.detail.dicomNotShownYet')}</p>
            <p className="mt-1 max-w-md text-sm text-slate-500">{t('cases.detail.dicomNotShownBody')}</p>
          </div>
        ) : (
          <div className={simple ? 'h-[30vh] min-h-[220px] sm:h-[44vh] lg:h-[min(60vh,680px)]' : ''}>
            <DicomViewer frames={viewFrames} loading={loading} fill={simple} simple={simple} className={simple ? '' : 'min-h-[480px] xl:min-h-[560px]'} />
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
