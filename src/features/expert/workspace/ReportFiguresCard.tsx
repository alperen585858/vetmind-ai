import { useEffect, useState } from 'react'
import { ImagePlus, ListOrdered, Plus, Trash2 } from 'lucide-react'
import { previewReportFigure, saveReportFigureSpecs } from '../../../shared/api/reports'
import { SPINE_LEVELS } from '../../../shared/lib/cordLesion'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { BackendDraftReport, FigureItem, ReportFigureSpec } from '../../../shared/types/report'

export const LEVEL_MAP_ID = 'levelmap'
export const PANEL_ID = 'panel'
/** Panel ids in order; the expert report uses up to four image panels besides the level map. */
export const PANEL_IDS = [PANEL_ID, 'panel2', 'panel3', 'panel4'] as const
const MAX_LEVEL_SLICES = 2
const MAX_PANEL_SLICES = 4

/** Replace / add / drop the spec with ``id`` (keeping its title); empty specs are removed. */
export function withSpecItems(
  specs: ReportFigureSpec[],
  id: string,
  kind: ReportFigureSpec['kind'],
  items: FigureItem[],
): ReportFigureSpec[] {
  const existing = specs.find((s) => s.figure_id === id)
  if (!items.length) return specs.filter((s) => s.figure_id !== id)
  const spec: ReportFigureSpec = { ...existing, figure_id: id, kind, items }
  if (existing) return specs.map((s) => (s.figure_id === id ? spec : s))
  // Level map first, like the expert report; panels in the order they were started.
  return kind === 'level_map' ? [spec, ...specs] : [...specs, spec]
}

const sameSlice = (a: FigureItem, b: FigureItem) =>
  a.sop_instance_uid === b.sop_instance_uid && (a.frame_index ?? 0) === (b.frame_index ?? 0)

export function isInPanels(specs: ReportFigureSpec[], item: FigureItem): boolean {
  return specs.some((s) => s.kind === 'panel' && s.items.some((it) => sameSlice(it, item)))
}

/** #411: a key image goes into the first panel with room, else a new one; null when all are full. */
export function withKeyImage(specs: ReportFigureSpec[], item: FigureItem): ReportFigureSpec[] | null {
  if (isInPanels(specs, item)) return specs
  const id = PANEL_IDS.find((p) => (specs.find((s) => s.figure_id === p)?.items.length ?? 0) < MAX_PANEL_SLICES)
  if (!id) return null
  return withSpecItems(specs, id, 'panel', [...(specs.find((s) => s.figure_id === id)?.items ?? []), item])
}

/** Imaged-field limits on the level map ("Görüntü alanının sınırları …" in the PDF). */
export function withFieldOfView(
  specs: ReportFigureSpec[],
  cranial: string,
  caudal: string,
): ReportFigureSpec[] {
  return specs.map((s) =>
    s.figure_id === LEVEL_MAP_ID ? { ...s, field_cranial: cranial, field_caudal: caudal } : s,
  )
}

export function withSpecTitle(specs: ReportFigureSpec[], id: string, title: string): ReportFigureSpec[] {
  return specs.map((s) => (s.figure_id === id ? { ...s, title: title.trim() } : s))
}

/** Workspace card: the level map and image panels the PDF will show, with live previews. */
export function ReportFiguresCard({
  caseId,
  specs,
  immutable,
  getCurrentItem,
  onSaved,
  onError,
  bare = false,
}: {
  caseId: string
  specs: ReportFigureSpec[]
  immutable: boolean
  getCurrentItem: () => FigureItem | null
  onSaved: (draft: BackendDraftReport) => void
  onError: (message: string) => void
  /** Inside a workspace section: no card frame, no title. */
  bare?: boolean
}) {
  const { t } = useLocale()
  const [busy, setBusy] = useState(false)
  const levelMap = specs.find((s) => s.figure_id === LEVEL_MAP_ID)
  const panels = PANEL_IDS.map((id) => specs.find((s) => s.figure_id === id)).filter(
    (s): s is ReportFigureSpec => Boolean(s),
  )
  // Always show one panel slot to fill; a new slot only once the last one has a slice.
  const freeId = PANEL_IDS.find((id) => !specs.some((s) => s.figure_id === id))
  const [openNew, setOpenNew] = useState(false)
  const showEmptyPanel = Boolean(freeId) && (panels.length === 0 || openNew)

  const save = async (next: ReportFigureSpec[]) => {
    setBusy(true)
    try {
      onSaved(await saveReportFigureSpecs(caseId, next))
      return true
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const addSlice = async (id: string, level: string, note: string, title: string) => {
    const item = getCurrentItem()
    if (!item) return false
    const current = specs.find((s) => s.figure_id === id)
    const items = [...(current?.items ?? []), { ...item, label: level.trim(), note: note.trim() }].slice(
      -MAX_PANEL_SLICES,
    )
    let next = withSpecItems(specs, id, 'panel', items)
    if (!current && title.trim()) next = withSpecTitle(next, id, title)
    const ok = await save(next)
    if (ok && !current) setOpenNew(false)
    return ok
  }

  const removeItem = (spec: ReportFigureSpec, index: number) =>
    void save(withSpecItems(specs, spec.figure_id, spec.kind, spec.items.filter((_, i) => i !== index)))

  const lock = immutable || busy

  return (
    <section className={bare ? 'space-y-3' : 'space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-soft'}>
      <header>
        {bare ? null : <h3 className="font-display text-sm font-semibold text-navy-900">{t('figures.title')}</h3>}
        <p className="text-xs text-slate-500">{t('figures.hint')}</p>
      </header>

      <FigureBlock
        icon={<ListOrdered className="h-4 w-4" aria-hidden />}
        title={t('figures.levelMap', { n: levelMap?.items.length ?? 0, max: MAX_LEVEL_SLICES })}
        empty={t('figures.levelMapEmpty')}
        caseId={caseId}
        spec={levelMap}
        immutable={lock}
        itemLabel={(it, i) => `${i + 1}. ${t('figures.levelCount', { n: it.marks?.length ?? 0 })}${arrowCount(it)}`}
        onRemove={(i) => levelMap && removeItem(levelMap, i)}
      >
        {levelMap && !immutable ? (
          <FieldOfView
            cranial={levelMap.field_cranial ?? ''}
            caudal={levelMap.field_caudal ?? ''}
            disabled={lock}
            onChange={(cranial, caudal) => void save(withFieldOfView(specs, cranial, caudal))}
          />
        ) : null}
      </FigureBlock>

      {panels.map((spec, n) => (
        <PanelBlock
          key={spec.figure_id}
          index={n}
          caseId={caseId}
          spec={spec}
          immutable={lock}
          onAdd={(level, note) => addSlice(spec.figure_id, level, note, '')}
          onTitle={(title) => void save(withSpecTitle(specs, spec.figure_id, title))}
          onRemove={(i) => removeItem(spec, i)}
        />
      ))}

      {showEmptyPanel && freeId ? (
        <PanelBlock
          key={`new-${freeId}`}
          index={panels.length}
          caseId={caseId}
          spec={undefined}
          immutable={lock}
          onAdd={(level, note, title) => addSlice(freeId, level, note, title)}
          onTitle={() => undefined}
          onRemove={() => undefined}
        />
      ) : null}

      {!immutable && freeId && !showEmptyPanel ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpenNew(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-teal-400 hover:text-teal-700 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> {t('figures.newPanel')}
        </button>
      ) : null}
    </section>
  )
}

function FieldOfView({
  cranial,
  caudal,
  disabled,
  onChange,
}: {
  cranial: string
  caudal: string
  disabled: boolean
  onChange: (cranial: string, caudal: string) => void
}) {
  const { t } = useLocale()
  const select = (value: string, label: string, set: (v: string) => void) => (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => set(e.target.value)}
      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-teal-400 disabled:opacity-50"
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
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
      <span>{t('figures.fieldOfView')}</span>
      {select(cranial, t('figures.fieldCranial'), (v) => onChange(v, caudal))}
      <span aria-hidden>–</span>
      {select(caudal, t('figures.fieldCaudal'), (v) => onChange(cranial, v))}
    </div>
  )
}

function arrowCount(it: FigureItem) {
  return it.arrows?.length ? ` · ${it.arrows.length}↘` : ''
}

function PanelBlock({
  index,
  caseId,
  spec,
  immutable,
  onAdd,
  onTitle,
  onRemove,
}: {
  index: number
  caseId: string
  spec: ReportFigureSpec | undefined
  immutable: boolean
  onAdd: (level: string, note: string, title: string) => Promise<boolean>
  onTitle: (title: string) => void
  onRemove: (index: number) => void
}) {
  const { t } = useLocale()
  const [level, setLevel] = useState('')
  const [note, setNote] = useState('')
  const [title, setTitle] = useState(spec?.title ?? '')
  useEffect(() => setTitle(spec?.title ?? ''), [spec?.title])
  const full = (spec?.items.length ?? 0) >= MAX_PANEL_SLICES
  const input =
    'rounded-lg border border-slate-200 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-teal-400'

  const add = async () => {
    if (await onAdd(level, note, title)) {
      setLevel('')
      setNote('')
    }
  }

  return (
    <FigureBlock
      icon={<ImagePlus className="h-4 w-4" aria-hidden />}
      title={t('figures.panelN', { k: index + 1, n: spec?.items.length ?? 0, max: MAX_PANEL_SLICES })}
      empty={t('figures.panelEmpty')}
      caseId={caseId}
      spec={spec}
      immutable={immutable}
      itemLabel={(it, i) =>
        `${String.fromCharCode(65 + i)}${it.label ? ` · ${it.label}` : ''}${it.note ? ` · ${it.note}` : ''}${arrowCount(it)}`
      }
      onRemove={onRemove}
    >
      {!immutable ? (
        <div className="space-y-2">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => spec && title.trim() !== (spec.title ?? '') && onTitle(title)}
            maxLength={160}
            placeholder={t('figures.panelTitle')}
            aria-label={t('figures.panelTitle')}
            className={`${input} w-full`}
          />
          {!full ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={level}
                onChange={(e) => setLevel(e.target.value)}
                maxLength={40}
                placeholder={t('figures.panelLevel')}
                aria-label={t('figures.panelLevel')}
                className={`${input} w-24`}
              />
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder={t('figures.panelNote')}
                aria-label={t('figures.panelNote')}
                className={`${input} min-w-0 flex-1`}
              />
              <button
                type="button"
                disabled={immutable}
                onClick={() => void add()}
                className="rounded-lg bg-[#0D827B] px-3 py-1 text-xs font-semibold text-white hover:bg-[#0b6f69] disabled:opacity-50"
              >
                {t('figures.addSlice')}
              </button>
            </div>
          ) : null}
          <p className="text-[11px] text-slate-400">{t('figures.arrowHint')}</p>
        </div>
      ) : null}
    </FigureBlock>
  )
}

function FigureBlock({
  icon,
  title,
  empty,
  caseId,
  spec,
  immutable,
  itemLabel,
  onRemove,
  children,
}: {
  icon: React.ReactNode
  title: string
  empty: string
  caseId: string
  spec: ReportFigureSpec | undefined
  immutable: boolean
  itemLabel: (item: FigureItem, index: number) => string
  onRemove: (index: number) => void
  children?: React.ReactNode
}) {
  const { t } = useLocale()
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  // The title only changes the legend, not the picture: keep it out of the preview key.
  const key = spec ? JSON.stringify({ kind: spec.kind, items: spec.items }) : ''

  useEffect(() => {
    if (!spec) {
      setUrl(null)
      return
    }
    let alive = true
    let made: string | null = null
    setFailed(false)
    previewReportFigure(caseId, spec)
      .then((blob) => {
        if (!alive) return
        made = URL.createObjectURL(blob)
        setUrl(made)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
      if (made) URL.revokeObjectURL(made)
    }
    // The spec content is the dependency; ``spec`` itself is a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, key])

  return (
    <div className="space-y-2 rounded-xl bg-slate-50/80 p-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
        <span className="text-teal-600">{icon}</span>
        {title}
      </p>
      {spec ? (
        <>
          {url ? (
            <img src={url} alt={title} className="w-full rounded-lg border border-slate-200" />
          ) : (
            <p className="text-xs text-slate-500">{failed ? t('figures.previewFailed') : t('figures.previewLoading')}</p>
          )}
          <ul className="flex flex-wrap gap-1.5">
            {spec.items.map((it, i) => (
              <li
                key={`${it.sop_instance_uid}-${i}`}
                className="flex max-w-full items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200"
              >
                <span className="truncate">{itemLabel(it, i)}</span>
                {!immutable ? (
                  <button
                    type="button"
                    aria-label={t('figures.remove')}
                    title={t('figures.remove')}
                    onClick={() => onRemove(i)}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-xs text-slate-500">{empty}</p>
      )}
      {children}
    </div>
  )
}
