import { useMemo, useState } from 'react'
import { Crosshair, Spline } from 'lucide-react'
import { buildSpineMap, type SpineSegment, type SpineState } from '../../../shared/lib/spineMap'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ReportFigureSpec } from '../../../shared/types/report'

const FILL: Record<SpineState, string> = {
  lesion: 'bg-rose-500 ring-rose-600 text-white',
  mentioned: 'bg-amber-300 ring-amber-400 text-amber-950',
  normal: 'bg-emerald-200 ring-emerald-300 text-emerald-900',
  none: 'bg-slate-100 ring-slate-200 text-slate-500',
}
const DOT: Record<SpineState, string> = {
  lesion: 'bg-rose-500',
  mentioned: 'bg-amber-300',
  normal: 'bg-emerald-300',
  none: 'bg-slate-200',
}

/** Spine at a glance: lesion levels from the level map, levels the report names, lesion ranges. */
export function SpineMapCard({
  figureSpecs,
  texts,
  region,
  onJump,
  bare = false,
}: {
  figureSpecs: ReportFigureSpec[]
  /** Findings and impression as they stand in the editor. */
  texts: string[]
  region?: string
  /** Show a level-map slice in the viewer. */
  onJump?: (slice: { sop: string; frameIndex?: number | null }, level: string) => void
  /** Inside a workspace section: no card frame, no title. */
  bare?: boolean
}) {
  const { t } = useLocale()
  // Keyed on the text itself: the parent passes a new array on every render.
  const textKey = texts.join('\u0000')
  const map = useMemo(
    () => buildSpineMap({ figureSpecs, texts: textKey.split('\u0000'), region }),
    [figureSpecs, textKey, region],
  )
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = map.segments.find((s) => s.id === selectedId) ?? null
  const template = map.segments.map((s) => (s.kind === 'body' ? 'minmax(0,3fr)' : 'minmax(0,1fr)')).join(' ')
  const col = (id: string) => map.segments.findIndex((s) => s.id === id) + 1
  const marked = map.segments.some((s) => s.state !== 'none')

  const pick = (s: SpineSegment) => {
    setSelectedId((cur) => (cur === s.id ? null : s.id))
    if (s.slices[0] && onJump) onJump(s.slices[0], s.id)
  }

  return (
    <section className={bare ? 'space-y-3' : 'space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-soft'}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {bare ? null : (
          <h3 className="flex items-center gap-1.5 font-display text-sm font-semibold text-navy-900">
            <Spline className="h-4 w-4 text-teal-600" aria-hidden />
            {t('spineMap.title')}
          </h3>
        )}
        <ul className="ml-auto flex flex-wrap gap-3 text-[11px] text-slate-500">
          {(['lesion', 'mentioned', 'normal'] as const).map((st) => (
            <li key={st} className="flex items-center gap-1">
              <span className={`h-2.5 w-2.5 rounded-sm ${DOT[st]}`} aria-hidden />
              {t(`spineMap.state.${st}`)}
            </li>
          ))}
        </ul>
      </header>

      <div>
        <div>
          {/* Lesion ranges named in the report, above the column. */}
          <div className="grid h-5 items-center" style={{ gridTemplateColumns: template }}>
            {map.spans.map((sp, i) => (
              <div
                key={`${sp.from}-${sp.to}-${i}`}
                title={sp.sentence}
                className="h-2 rounded-full bg-rose-400/70"
                style={{ gridColumn: `${col(sp.from)} / ${col(sp.to) + 1}`, gridRow: 1 }}
              />
            ))}
          </div>
          <div className="grid items-center gap-y-1" style={{ gridTemplateColumns: template }} role="list">
            {map.segments.map((s) => (
              <button
                key={s.id}
                type="button"
                role="listitem"
                onClick={() => pick(s)}
                title={[s.id, t(`spineMap.state.${s.state}`), ...s.sentences].join('\n')}
                aria-label={`${s.id}: ${t(`spineMap.state.${s.state}`)}`}
                aria-pressed={selectedId === s.id}
                className={`ring-1 ring-inset transition hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                  FILL[s.state]
                } ${s.kind === 'body' ? 'mx-px h-9 rounded-md' : 'h-5 rounded-full'} ${
                  selectedId === s.id ? 'outline outline-2 outline-offset-1 outline-navy-900' : ''
                }`}
              />
            ))}
          </div>
          <div className="mt-1 grid" style={{ gridTemplateColumns: template }} aria-hidden>
            {map.segments.map((s) => (
              <span key={s.id} className="truncate text-center text-[9px] font-medium text-slate-500">
                {s.kind === 'body' ? s.id : ''}
              </span>
            ))}
          </div>
        </div>
      </div>

      {selected ? (
        <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-sm ${DOT[selected.state]}`} aria-hidden />
            <span className="font-semibold text-navy-900">{selected.id}</span>
            <span className="text-slate-500">{t(`spineMap.state.${selected.state}`)}</span>
            {selected.slices[0] && onJump ? (
              <button
                type="button"
                onClick={() => onJump(selected.slices[0], selected.id)}
                className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold text-teal-700 hover:bg-teal-50"
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden />
                {t('spineMap.showSlice')}
              </button>
            ) : null}
          </div>
          {selected.sentences.length ? (
            <ul className="mt-1.5 space-y-1">
              {selected.sentences.map((s) => (
                <li key={s} className="leading-snug">
                  {s}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-slate-500">{t('spineMap.noSentence')}</p>
          )}
        </div>
      ) : (
        marked ? (
          <p className="text-[11px] text-slate-500">{t('spineMap.hint')}</p>
        ) : (
          <p className="rounded-xl bg-teal-50/70 px-3 py-2 text-xs leading-snug text-teal-900 ring-1 ring-inset ring-teal-100">
            {t('spineMap.empty')}
          </p>
        )
      )}
    </section>
  )
}
