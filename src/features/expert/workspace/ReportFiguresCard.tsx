import { useEffect, useState } from 'react'
import { ImagePlus, ListOrdered, Trash2 } from 'lucide-react'
import { previewReportFigure, saveReportFigureSpecs } from '../../../shared/api/reports'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { BackendDraftReport, FigureItem, ReportFigureSpec } from '../../../shared/types/report'

export const LEVEL_MAP_ID = 'levelmap'
export const PANEL_ID = 'panel'
const MAX_LEVEL_SLICES = 2
const MAX_PANEL_SLICES = 4

/** Replace / add / drop the spec with ``id``; empty specs are removed. */
export function withSpecItems(
  specs: ReportFigureSpec[],
  id: string,
  kind: ReportFigureSpec['kind'],
  items: FigureItem[],
): ReportFigureSpec[] {
  const rest = specs.filter((s) => s.figure_id !== id)
  if (!items.length) return rest
  const spec: ReportFigureSpec = { figure_id: id, kind, items }
  // Level map first, like the expert report.
  return kind === 'level_map' ? [spec, ...rest] : [...rest, spec]
}

/** Workspace card: the level map and A–D panel the PDF will show, with live previews. */
export function ReportFiguresCard({
  caseId,
  specs,
  immutable,
  getCurrentItem,
  onSaved,
  onError,
}: {
  caseId: string
  specs: ReportFigureSpec[]
  immutable: boolean
  getCurrentItem: () => FigureItem | null
  onSaved: (draft: BackendDraftReport) => void
  onError: (message: string) => void
}) {
  const { t } = useLocale()
  const [panelLevel, setPanelLevel] = useState('')
  const [busy, setBusy] = useState(false)
  const levelMap = specs.find((s) => s.figure_id === LEVEL_MAP_ID)
  const panel = specs.find((s) => s.figure_id === PANEL_ID)

  const save = async (next: ReportFigureSpec[]) => {
    setBusy(true)
    try {
      onSaved(await saveReportFigureSpecs(caseId, next))
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const addPanelSlice = () => {
    const item = getCurrentItem()
    if (!item) return
    const items = [...(panel?.items ?? []), { ...item, label: panelLevel.trim() }].slice(-MAX_PANEL_SLICES)
    void save(withSpecItems(specs, PANEL_ID, 'panel', items))
    setPanelLevel('')
  }

  const removeItem = (spec: ReportFigureSpec, index: number) =>
    void save(withSpecItems(specs, spec.figure_id, spec.kind, spec.items.filter((_, i) => i !== index)))

  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-soft">
      <header>
        <h3 className="font-display text-sm font-semibold text-navy-900">{t('figures.title')}</h3>
        <p className="text-xs text-slate-500">{t('figures.hint')}</p>
      </header>

      <FigureBlock
        icon={<ListOrdered className="h-4 w-4" aria-hidden />}
        title={t('figures.levelMap', { n: levelMap?.items.length ?? 0, max: MAX_LEVEL_SLICES })}
        empty={t('figures.levelMapEmpty')}
        caseId={caseId}
        spec={levelMap}
        immutable={immutable || busy}
        itemLabel={(it, i) => `${i + 1}. ${t('figures.levelCount', { n: it.marks?.length ?? 0 })}`}
        onRemove={(i) => levelMap && removeItem(levelMap, i)}
      />

      <FigureBlock
        icon={<ImagePlus className="h-4 w-4" aria-hidden />}
        title={t('figures.panel', { n: panel?.items.length ?? 0, max: MAX_PANEL_SLICES })}
        empty={t('figures.panelEmpty')}
        caseId={caseId}
        spec={panel}
        immutable={immutable || busy}
        itemLabel={(it, i) => `${String.fromCharCode(65 + i)}${it.label ? ` · ${it.label}` : ''}`}
        onRemove={(i) => panel && removeItem(panel, i)}
      >
        {!immutable ? (
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={panelLevel}
              onChange={(e) => setPanelLevel(e.target.value)}
              maxLength={40}
              placeholder={t('figures.panelLevel')}
              aria-label={t('figures.panelLevel')}
              className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-teal-400"
            />
            <button
              type="button"
              disabled={busy}
              onClick={addPanelSlice}
              className="rounded-lg bg-[#0D827B] px-3 py-1 text-xs font-semibold text-white hover:bg-[#0b6f69] disabled:opacity-50"
            >
              {t('figures.addSlice')}
            </button>
          </div>
        ) : null}
      </FigureBlock>
    </section>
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
  const key = spec ? JSON.stringify(spec) : ''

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
              <li key={`${it.sop_instance_uid}-${i}`} className="flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">
                {itemLabel(it, i)}
                {!immutable ? (
                  <button type="button" aria-label={t('figures.remove')} title={t('figures.remove')} onClick={() => onRemove(i)} className="text-slate-400 hover:text-rose-600">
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
