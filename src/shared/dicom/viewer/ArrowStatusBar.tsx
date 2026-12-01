import { ArrowDownRight, Undo2 } from 'lucide-react'
import { useLocale } from '../../shell/LocaleContext'
import type { FigureArrowColor } from '../../types/report'
import { ARROW_HEX } from './viewerParts'

const COLORS: FigureArrowColor[] = ['yellow', 'cyan', 'red']

/** Arrow tool: colour, how many arrows this slice has, undo / clear. Arrows go into the next figure slice. */
export function ArrowStatusBar({
  count,
  max,
  color,
  onColor,
  onUndo,
  onClear,
}: {
  count: number
  max: number
  color: FigureArrowColor
  onColor: (c: FigureArrowColor) => void
  onUndo: () => void
  onClear: () => void
}) {
  const { t } = useLocale()
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0b1727] px-3 py-1.5 text-[11px] text-slate-200"
      role="status"
      aria-live="polite"
    >
      <ArrowDownRight className="h-3.5 w-3.5 text-amber-300" aria-hidden />
      <span className="text-slate-300">{t('arrows.hint')}</span>
      <span className="font-mono text-slate-400">
        {count}/{max}
      </span>
      <span className="flex items-center gap-1" role="radiogroup" aria-label={t('arrows.color')}>
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={color === c}
            aria-label={t(`arrows.${c}`)}
            title={t(`arrows.${c}`)}
            onClick={() => onColor(c)}
            className={`h-4 w-4 rounded-full ring-offset-1 ring-offset-[#0b1727] ${color === c ? 'ring-2 ring-white' : ''}`}
            style={{ background: ARROW_HEX[c] }}
          />
        ))}
      </span>
      <span className="ml-auto flex items-center gap-1">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40"
          disabled={!count}
          onClick={onUndo}
        >
          <Undo2 className="h-3 w-3" aria-hidden /> {t('vhs.undo')}
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40"
          disabled={!count}
          onClick={onClear}
        >
          {t('vhs.clear')}
        </button>
      </span>
    </div>
  )
}
