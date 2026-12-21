import { useCallback, useEffect, useRef, useState } from 'react'
import { LayoutTemplate, Save, Trash2, Undo2 } from 'lucide-react'
import { getUserSettings, updateUserSettings, type ReportTemplate } from '../../../shared/api'
import { studyLabel } from '../../../shared/lib/displayClean'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ReportSections, SectionKey } from '../../../shared/types'

/**
 * Whole-report templates ("Normal toraks grafisi"): one click fills every section the template
 * has text for. Personal, stored in the radiologist's server-side settings.
 */

export const MAX_TEMPLATES = 50
const TEMPLATE_KEYS: SectionKey[] = ['klinikOzet', 'bulgular', 'degerlendirme', 'ayiriciTanilar', 'oneriler']

export type StudyKind = { modality?: string | null; region?: string | null }

/** Report with the template's non-empty sections written in; the rest stays as it was. */
export function applyTemplate(current: ReportSections, tpl: ReportTemplate): ReportSections {
  const next = { ...current }
  for (const key of TEMPLATE_KEYS) {
    const text = (tpl.sections[key] ?? '').trim()
    if (text) next[key] = text
  }
  return next
}

/** Templates for this study first (exact match, then modality only), then the general ones. */
export function templatesForStudy(all: ReportTemplate[], study: StudyKind): ReportTemplate[] {
  const score = (tpl: ReportTemplate) => {
    if (tpl.modality && study.modality && tpl.modality !== study.modality) return -1
    if (tpl.region && study.region && tpl.region !== study.region) return -1
    return (tpl.modality ? 2 : 0) + (tpl.region ? 1 : 0)
  }
  return all
    .map((tpl, i) => ({ tpl, s: score(tpl), i }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.tpl)
}

/**
 * The one template made for exactly this study (its modality and region both match), offered as a
 * one-click chip. None when no study-specific template fits, or when several do and the
 * specialist has to choose in the menu.
 */
export function suggestedTemplate(all: ReportTemplate[], study: StudyKind): ReportTemplate | null {
  if (!study.modality || !study.region) return null
  const exact = all.filter((tpl) => tpl.modality === study.modality && tpl.region === study.region)
  return exact.length === 1 ? exact[0] : null
}

/** Sections worth saving from the current report (all empty → nothing to save). */
export function templateSectionsFrom(value: ReportSections): ReportTemplate['sections'] | null {
  const out: ReportTemplate['sections'] = {}
  for (const key of TEMPLATE_KEYS) {
    const text = (value[key] ?? '').trim()
    if (text) out[key] = text
  }
  return Object.keys(out).length ? out : null
}

function useReportTemplates(enabled: boolean) {
  const [templates, setTemplates] = useState<ReportTemplate[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void getUserSettings()
      .then((s) => {
        if (!cancelled) setTemplates(s.report_templates ?? [])
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [enabled])

  const save = useCallback(async (next: Array<Omit<ReportTemplate, 'template_id'> & { template_id?: string }>) => {
    try {
      const s = await updateUserSettings({ report_templates: next })
      setTemplates(s.report_templates ?? [])
      setError(null)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [])

  return { templates, loaded, error, save }
}

export function TemplateMenu({
  value,
  onChange,
  study,
}: {
  value: ReportSections
  onChange: (next: ReportSections) => void
  study: StudyKind
}) {
  const { t } = useLocale()
  const api = useReportTemplates(true)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [forStudy, setForStudy] = useState(true)
  const [busy, setBusy] = useState(false)
  const [undo, setUndo] = useState<{ before: ReportSections; name: string } | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  // The undo offer disappears after a short while.
  useEffect(() => {
    if (!undo) return
    const id = window.setTimeout(() => setUndo(null), 15_000)
    return () => window.clearTimeout(id)
  }, [undo])

  const list = templatesForStudy(api.templates, study)
  const suggestion = suggestedTemplate(api.templates, study)
  const [suggestionUsed, setSuggestionUsed] = useState(false)
  const sections = templateSectionsFrom(value)
  const studyName = study.modality || study.region ? studyLabel(t, study.modality ?? null, study.region ?? null) : ''

  const use = (tpl: ReportTemplate) => {
    setSuggestionUsed(true)
    setUndo({ before: value, name: tpl.name })
    onChange(applyTemplate(value, tpl))
    setOpen(false)
  }

  const confirmSave = async () => {
    if (!name.trim() || !sections) return
    setBusy(true)
    const ok = await api.save([
      ...api.templates,
      {
        name: name.trim(),
        modality: forStudy ? study.modality ?? null : null,
        region: forStudy ? study.region ?? null : null,
        sections,
      },
    ])
    setBusy(false)
    if (ok) {
      setSaving(false)
      setName('')
    }
  }

  const remove = (id: string) => void api.save(api.templates.filter((x) => x.template_id !== id))

  return (
    <div ref={box} className="relative flex shrink-0 items-center gap-1">
      {undo ? (
        <button
          type="button"
          onClick={() => {
            onChange(undo.before)
            setUndo(null)
          }}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-amber-700 transition hover:bg-amber-50"
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden />
          {t('readingRoom.templates.undo', { name: undo.name })}
        </button>
      ) : null}
      {suggestion && !undo && !suggestionUsed ? (
        <button
          type="button"
          onClick={() => use(suggestion)}
          title={t('readingRoom.templates.suggestHint')}
          className="inline-flex max-w-[14rem] items-center gap-1 truncate rounded-full bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 ring-1 ring-inset ring-teal-200 transition hover:bg-teal-100"
        >
          {t('readingRoom.templates.suggest', { name: suggestion.name })}
        </button>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setSaving(false)
        }}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-teal-700 transition hover:bg-teal-50"
      >
        <LayoutTemplate className="h-3.5 w-3.5" aria-hidden />
        {t('readingRoom.templates.button')}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t('readingRoom.templates.title')}
          className="absolute right-0 top-full z-30 mt-1 w-80 rounded-xl bg-white p-3 text-left shadow-lg ring-1 ring-slate-200"
        >
          {saving ? (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-slate-700">{t('readingRoom.templates.saveTitle')}</p>
              <label className="block text-xs text-slate-500">
                {t('readingRoom.templates.name')}
                <input
                  autoFocus
                  value={name}
                  maxLength={80}
                  placeholder={t('readingRoom.templates.namePlaceholder')}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void confirmSave()
                    }
                  }}
                  className="mt-1 block w-full rounded-md border-0 px-2 py-1.5 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
                />
              </label>
              {studyName ? (
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input type="checkbox" checked={forStudy} onChange={(e) => setForStudy(e.target.checked)} />
                  {t('readingRoom.templates.onlyStudy', { study: studyName })}
                </label>
              ) : null}
              <p className="text-[11px] leading-relaxed text-slate-500">{t('readingRoom.templates.saveHint')}</p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaving(false)}
                  className="rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={!name.trim() || busy}
                  onClick={() => void confirmSave()}
                  className="rounded-md bg-teal-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {!api.loaded ? (
                <p className="px-1 py-2 text-xs text-slate-400">{t('common.loading')}</p>
              ) : list.length ? (
                <ul className="max-h-72 space-y-0.5 overflow-y-auto">
                  {list.map((tpl) => (
                    <li key={tpl.template_id} className="group flex items-start gap-1">
                      <button
                        type="button"
                        onClick={() => use(tpl)}
                        className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left transition hover:bg-teal-50"
                      >
                        <span className="block truncate text-xs font-semibold text-slate-800">{tpl.name}</span>
                        <span className="block truncate text-[11px] text-slate-500">
                          {tpl.modality || tpl.region
                            ? studyLabel(t, tpl.modality ?? null, tpl.region ?? null)
                            : t('readingRoom.templates.anyStudy')}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(tpl.template_id)}
                        aria-label={t('readingRoom.templates.delete', { name: tpl.name })}
                        title={t('common.delete')}
                        className="mt-1 rounded p-1 text-slate-300 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 focus:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-1 py-2 text-xs leading-relaxed text-slate-500">{t('readingRoom.templates.empty')}</p>
              )}
              {api.error ? <p className="mt-1 px-1 text-[11px] text-rose-600">{api.error}</p> : null}
              <button
                type="button"
                disabled={!sections || api.templates.length >= MAX_TEMPLATES}
                onClick={() => {
                  setName('')
                  setForStudy(true)
                  setSaving(true)
                }}
                title={api.templates.length >= MAX_TEMPLATES ? t('readingRoom.templates.full', { max: MAX_TEMPLATES }) : undefined}
                className="mt-2 flex w-full items-center gap-1.5 rounded-md border-t border-slate-100 px-2 pt-2 text-xs font-medium text-teal-700 transition hover:text-teal-800 disabled:cursor-not-allowed disabled:text-slate-300"
              >
                <Save className="h-3.5 w-3.5" aria-hidden />
                {t('readingRoom.templates.saveCurrent')}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
