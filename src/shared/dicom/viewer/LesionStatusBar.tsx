import { useState } from 'react'
import { Brush as BrushIcon, Eraser, Undo2 } from 'lucide-react'
import type { LesionPainter } from '../../hooks/useLesionMasks'
import { useLocale } from '../../shell/LocaleContext'
import type { Brush } from './LesionLayer'

export const MAX_BRUSH = 60

const BUTTON = 'inline-flex items-center gap-1 rounded px-2 py-1 text-slate-300 hover:bg-white/10 disabled:opacity-40'

/** Brush, name and save for the lesion being painted. */
export function LesionStatusBar({
  painter,
  brush,
  onBrush,
  otherSeries,
}: {
  painter: LesionPainter
  brush: Brush
  onBrush: (b: Brush) => void
  /** The shown series is not the one this lesion is on. */
  otherSeries: boolean
}) {
  const { t } = useLocale()
  /** Asked in place: a dialog would not show over the full-screen image. */
  const [sure, setSure] = useState(false)
  const { draft, dirty, saving } = painter
  const count = draft.slices.size
  const discard = () => {
    if (dirty && !sure) return setSure(true)
    setSure(false)
    painter.discard()
  }
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0b1727] px-3 py-1.5 text-[11px] text-slate-200"
      data-testid="lesion-bar"
      // Letters and arrows typed here are not viewer shortcuts.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <span className="inline-flex items-center gap-0.5">
        {[false, true].map((erase) => (
          <button
            key={String(erase)}
            type="button"
            aria-pressed={brush.erase === erase}
            onClick={() => onBrush({ ...brush, erase })}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 ${brush.erase === erase ? 'bg-[#0D827B] text-white' : 'text-slate-300 hover:bg-white/10'}`}
          >
            {erase ? <Eraser className="h-3.5 w-3.5" aria-hidden /> : <BrushIcon className="h-3.5 w-3.5" aria-hidden />}
            {t(erase ? 'lesions.erase' : 'lesions.paint')}
          </button>
        ))}
      </span>
      <label className="inline-flex items-center gap-1.5 text-slate-300">
        {t('lesions.size')}
        <input
          type="range"
          min={1}
          max={MAX_BRUSH}
          value={brush.diameter}
          onChange={(e) => onBrush({ ...brush, diameter: Number(e.target.value) })}
          className="w-24 accent-teal-500"
        />
      </label>
      <input
        type="text"
        value={draft.label}
        maxLength={120}
        disabled={saving}
        placeholder={t('lesions.name')}
        aria-label={t('lesions.name')}
        onChange={(e) => painter.rename(e.target.value)}
        className="w-36 rounded border border-white/15 bg-black/40 px-2 py-1 text-slate-100 placeholder:text-slate-500"
      />
      <span className={otherSeries ? 'text-amber-300' : 'text-slate-400'} role="status">
        {otherSeries ? t('lesions.otherSeries') : count ? t('lesions.sliceCount', { count }) : t('lesions.hint')}
      </span>
      <span className="ml-auto flex items-center gap-1">
        <button type="button" className={BUTTON} disabled={!painter.canUndo || saving} onClick={painter.undo}>
          <Undo2 className="h-3 w-3" aria-hidden /> {t('vhs.undo')}
        </button>
        <button
          type="button"
          className={sure ? 'rounded bg-rose-700 px-2 py-1 text-white hover:bg-rose-600' : BUTTON}
          disabled={saving || (!dirty && !draft.maskId && !draft.label)}
          onClick={discard}
          onBlur={() => setSure(false)}
        >
          {t(sure ? 'lesions.discardSure' : 'lesions.discard')}
        </button>
        <button
          type="button"
          className="rounded bg-[#0D827B] px-2.5 py-1 font-semibold text-white hover:bg-[#0b6f69] disabled:opacity-40"
          disabled={!count || !dirty || saving}
          onClick={() => void painter.save()}
        >
          {t('lesions.save')}
        </button>
      </span>
    </div>
  )
}
