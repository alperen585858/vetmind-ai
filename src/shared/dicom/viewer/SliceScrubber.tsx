import { useRef } from 'react'
import type { SliceMarkTone } from '../../lib/sliceMarks'
import { useLocale } from '../../shell/LocaleContext'

const TONE: Record<SliceMarkTone, string> = {
  ai: 'bg-amber-400',
  done: 'bg-emerald-400',
  vet: 'bg-sky-400',
}

export type ScrubberMark = { index: number; label: string; tone: SliceMarkTone }

/**
 * Vertical slice bar beside the image: the whole series at a glance, a notch on every slice
 * with a finding mark. Click or drag to move; a notch click lands on that slice.
 */
export function SliceScrubber({
  total,
  index,
  marks,
  onSelect,
  title,
}: {
  total: number
  index: number
  marks: ScrubberMark[]
  onSelect: (index: number) => void
  title: (mark: ScrubberMark) => string
}) {
  const { t } = useLocale()
  const barRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  if (total < 2) return null
  const pct = (i: number) => (total === 1 ? 0 : (i / (total - 1)) * 100)

  const pick = (clientY: number) => {
    const r = barRef.current?.getBoundingClientRect()
    if (!r || r.height <= 0) return
    const f = Math.min(1, Math.max(0, (clientY - r.top) / r.height))
    onSelect(Math.round(f * (total - 1)))
  }

  return (
    <div className="flex w-7 shrink-0 flex-col items-center bg-[#050f1c] py-3" aria-hidden={false}>
      <div
        ref={barRef}
        role="slider"
        aria-label={t('common.slice')}
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={index + 1}
        className="relative w-2 flex-1 cursor-pointer rounded-full bg-white/10"
        onPointerDown={(e) => {
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          pick(e.clientY)
        }}
        onPointerMove={(e) => {
          if (dragging.current) pick(e.clientY)
        }}
        onPointerUp={() => {
          dragging.current = false
        }}
      >
        {marks.map((m) => (
          <button
            key={`${m.index}-${m.label}-${m.tone}`}
            type="button"
            title={title(m)}
            aria-label={title(m)}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onSelect(m.index)}
            className={`absolute left-1/2 h-1.5 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-black/40 transition hover:scale-125 ${TONE[m.tone]}`}
            style={{ top: `${pct(m.index)}%` }}
          />
        ))}
        <span
          className="pointer-events-none absolute left-1/2 h-3 w-5 -translate-x-1/2 -translate-y-1/2 rounded-md border-2 border-white bg-white/20 shadow transition-[top] duration-75"
          style={{ top: `${pct(index)}%` }}
        />
      </div>
      <span className="mt-2 font-mono text-[10px] leading-none text-slate-400">{index + 1}</span>
    </div>
  )
}
