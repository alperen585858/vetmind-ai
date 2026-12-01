import { ListOrdered, Undo2 } from 'lucide-react'
import { useLocale } from '../../shell/LocaleContext'
import { DISCS, type LevelDirection, type LevelItem } from '../../lib/levelMap'

/** Level map tool: where counting starts, which way, the named levels (click = lesion), add to report. */
export function LevelStatusBar({
  items,
  pointCount,
  start,
  direction,
  lesion,
  onStart,
  onDirection,
  onToggle,
  onUndo,
  onClear,
  onCommit,
}: {
  items: LevelItem[]
  pointCount: number
  start: string
  direction: LevelDirection
  lesion: ReadonlySet<string>
  onStart: (v: string) => void
  onDirection: (v: LevelDirection) => void
  onToggle: (label: string) => void
  onUndo: () => void
  onClear: () => void
  onCommit?: () => void
}) {
  const { t } = useLocale()
  const select = 'rounded border border-white/15 bg-[#132238] px-1 py-0.5 text-[11px] text-white focus:outline-none focus:ring-1 focus:ring-teal-400'
  return (
    <div className="flex flex-col gap-1.5 border-b border-white/10 bg-[#0b1727] px-3 py-1.5 text-[11px] text-slate-200" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <ListOrdered className="h-3.5 w-3.5 text-teal-300" aria-hidden />
        <span className="text-slate-300">{pointCount ? t('levels.hintMore') : t('levels.hintFirst')}</span>
        <label className="flex items-center gap-1 text-slate-400">
          {t('levels.start')}
          <select aria-label={t('levels.start')} value={start} onChange={(e) => onStart(e.target.value)} className={select}>
            {DISCS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <select
          aria-label={t('levels.direction')}
          value={direction}
          onChange={(e) => onDirection(e.target.value as LevelDirection)}
          className={select}
        >
          <option value="cranial">{t('levels.cranial')}</option>
          <option value="caudal">{t('levels.caudal')}</option>
        </select>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40" disabled={!pointCount} onClick={onUndo}>
            <Undo2 className="h-3 w-3" aria-hidden /> {t('vhs.undo')}
          </button>
          <button type="button" className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40" disabled={!pointCount} onClick={onClear}>
            {t('vhs.clear')}
          </button>
          {onCommit ? (
            <button
              type="button"
              className="rounded bg-[#0D827B] px-2 py-0.5 font-semibold text-white hover:bg-[#0b6f69] disabled:opacity-40"
              disabled={pointCount < 2}
              onClick={onCommit}
            >
              {t('levels.addFigure')}
            </button>
          ) : null}
        </span>
      </div>
      {items.length ? (
        <div className="flex flex-wrap items-center gap-1" aria-label={t('levels.toggleHint')}>
          {items.map((it) => {
            const on = lesion.has(it.label)
            return (
              <button
                key={it.label}
                type="button"
                aria-pressed={on}
                title={t('levels.toggleHint')}
                onClick={() => onToggle(it.label)}
                className={`rounded-full px-2 py-0.5 ${it.kind === 'body' ? 'text-[10px]' : ''} ${
                  on ? 'bg-[#e5484d] font-semibold text-white' : it.kind === 'body' ? 'border border-dashed border-white/20 text-slate-400 hover:bg-white/10' : 'border border-teal-400/50 text-slate-100 hover:bg-white/10'
                }`}
              >
                {it.label}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
