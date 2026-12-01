import { Ruler, Undo2 } from 'lucide-react'
import { useLocale } from '../../shell/LocaleContext'
import { CORD_POINT_COUNT, CORD_STEP_KEYS, SPINE_LEVELS, type CordLesionResult } from '../../lib/cordLesion'

export type CordCommit = CordLesionResult & { cranialLevel: string; caudalLevel: string }

/** Cord lesion tool: next point to place, or lesion length / L2 ratio with level pickers and "add to report". */
export function CordStatusBar({
  result,
  pointCount,
  cranialLevel,
  caudalLevel,
  onLevels,
  onUndo,
  onClear,
  onCommit,
}: {
  result: CordLesionResult | null
  pointCount: number
  cranialLevel: string
  caudalLevel: string
  onLevels: (cranial: string, caudal: string) => void
  onUndo: () => void
  onClear: () => void
  onCommit?: (r: CordCommit) => void
}) {
  const { t } = useLocale()
  const unit = result?.calibrated ? 'mm' : 'px'
  const select = (value: string, onChange: (v: string) => void, label: string) => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded border border-white/15 bg-[#132238] px-1 py-0.5 text-[11px] text-white focus:outline-none focus:ring-1 focus:ring-teal-400"
    >
      <option value="">—</option>
      {SPINE_LEVELS.map((l) => (
        <option key={l} value={l}>
          {l}
        </option>
      ))}
    </select>
  )
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0b1727] px-3 py-1.5 text-[11px] text-slate-200"
      role="status"
      aria-live="polite"
    >
      <Ruler className="h-3.5 w-3.5 text-violet-300" aria-hidden />
      {result ? (
        <span>
          <strong className="text-white">
            {t('cord.lesion', { v: result.lesionLength.toFixed(1), unit })}
          </strong>
          {' · '}
          {t('cord.ratio', { r: result.ratio.toFixed(1), l2: result.l2Length.toFixed(1), unit })}
          {result.myelomalaciaRisk ? <span className="ml-1 font-semibold text-amber-300">· {t('cord.risk')}</span> : null}
          {!result.calibrated ? <span className="ml-1 text-slate-400">· {t('cord.uncalibrated')}</span> : null}
        </span>
      ) : (
        <span>
          <span className="font-mono text-violet-200">
            {Math.min(pointCount + 1, CORD_POINT_COUNT)}/{CORD_POINT_COUNT}
          </span>{' '}
          {t(`cord.step.${CORD_STEP_KEYS[Math.min(pointCount, CORD_POINT_COUNT - 1)]}`)}
        </span>
      )}
      <span className="flex items-center gap-1 text-slate-400">
        {t('cord.levels')}
        {select(cranialLevel, (v) => onLevels(v, caudalLevel), t('cord.cranialLevel'))}
        –
        {select(caudalLevel, (v) => onLevels(cranialLevel, v), t('cord.caudalLevel'))}
      </span>
      <span className="ml-auto flex items-center gap-1">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40"
          disabled={!pointCount}
          onClick={onUndo}
        >
          <Undo2 className="h-3 w-3" aria-hidden /> {t('vhs.undo')}
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-40"
          disabled={!pointCount}
          onClick={onClear}
        >
          {t('vhs.clear')}
        </button>
        {result && onCommit ? (
          <button
            type="button"
            className="rounded bg-[#0D827B] px-2 py-0.5 font-semibold text-white hover:bg-[#0b6f69]"
            onClick={() => onCommit({ ...result, cranialLevel, caudalLevel })}
          >
            {t('vhs.addToReport')}
          </button>
        ) : null}
      </span>
    </div>
  )
}
