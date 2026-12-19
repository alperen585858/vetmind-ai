import { forwardRef } from 'react'
import { useLocale } from '../../shell/LocaleContext'
import { modalityLabel } from '../../lib/displayClean'
import type { DicomFramePreview } from '../../lib/dicomPreview'
import type { SeriesGroup } from './SeriesStrip'

/** Right half in compare mode: series picker, second canvas and its slice slider. */
export const ComparePanel = forwardRef<
  HTMLCanvasElement,
  {
    groups: SeriesGroup[]
    compareSeriesKey: string | null
    onCompareSeries: (key: string | null) => void
    poolSize: number
    compareIndex: number
    onCompareIndex: (index: number) => void
    size: { width: number; height: number } | null
  }
>(function ComparePanel({ groups, compareSeriesKey, onCompareSeries, poolSize, compareIndex, onCompareIndex, size }, ref) {
  const { t } = useLocale()
  return (
    <div className="flex w-1/2 flex-col items-center justify-center border-l border-white/10">
      {groups.length > 1 && (
        <select
          className="mb-1 max-w-[90%] rounded border border-white/10 bg-[#0b1727] px-2 py-0.5 text-[10px] text-slate-200"
          value={compareSeriesKey || ''}
          onChange={(e) => onCompareSeries(e.target.value || null)}
          aria-label={t('viewer.compareSeries')}
        >
          <option value="">{t('viewer.compareSame')}</option>
          {groups.map((s) => (
            <option key={s.key} value={s.key}>
              {s.modality ? `${modalityLabel(t, s.modality)} · ` : ''}
              {s.label} ({s.frames.length})
            </option>
          ))}
        </select>
      )}
      <canvas ref={ref} className={size ? '' : 'max-h-[min(58vh,600px)] max-w-full'} style={size ?? undefined} />
      {poolSize > 1 && (
        <input
          type="range"
          min={0}
          max={poolSize - 1}
          value={Math.min(compareIndex, poolSize - 1)}
          onChange={(e) => onCompareIndex(Number(e.target.value))}
          className="mt-2 w-4/5 accent-[#0D827B]"
          aria-label={t('viewer.compareSlice')}
        />
      )}
    </div>
  )
})

/** Corner text over the image: series name and slice number only. */
export function FrameInfoOverlay({ frame, index, total }: { frame: DicomFramePreview; index: number; total: number }) {
  const { t } = useLocale()
  return (
    <>
      <div className="pointer-events-none absolute left-3 top-3 text-[11px] leading-relaxed text-teal-100/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.8)]">
        {frame.seriesDescription && <p className="max-w-[260px] truncate font-medium">{frame.seriesDescription}</p>}
        <p className="text-slate-300">{t('viewer.sliceOf', { n: index + 1, total })}</p>
      </div>
    </>
  )
}
