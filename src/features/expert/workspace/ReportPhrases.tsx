import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, MessageSquareText, Search, Trash2 } from 'lucide-react'
import { getUserSettings, updateUserSettings, type ReportPhrase } from '../../../shared/api'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { SectionKey } from '../../../shared/types'

/**
 * Radiologist's saved report texts ("hazır metin"): standard sentences they would
 * otherwise retype in every report. Stored per user in server-side settings.
 */

export const MAX_PHRASES = 100

/** Section text with the phrase added at the end, on its own line when the section has text. */
export function appendPhrase(current: string, phrase: string): string {
  const base = current.replace(/\s+$/, '')
  const add = phrase.trim()
  if (!base) return add
  return `${base}\n${add}`
}

/** Phrases offered in ``section``: that section's own first, then the general ones. */
export function phrasesForSection(all: ReportPhrase[], section: SectionKey, query = ''): ReportPhrase[] {
  const q = query.trim().toLocaleLowerCase('tr')
  const match = (p: ReportPhrase) =>
    !q || p.title.toLocaleLowerCase('tr').includes(q) || p.text.toLocaleLowerCase('tr').includes(q)
  const own = all.filter((p) => p.section === section && match(p))
  const general = all.filter((p) => !p.section && match(p))
  return [...own, ...general]
}

export type ReportPhrasesApi = {
  phrases: ReportPhrase[]
  loaded: boolean
  error: string | null
  add: (p: { title: string; text: string; section: SectionKey | null }) => Promise<boolean>
  remove: (phraseId: string) => Promise<boolean>
}

export function useReportPhrases(enabled: boolean): ReportPhrasesApi {
  const [phrases, setPhrases] = useState<ReportPhrase[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void getUserSettings()
      .then((s) => {
        if (!cancelled) setPhrases(s.report_phrases ?? [])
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

  const save = useCallback(async (next: Array<Omit<ReportPhrase, 'phrase_id'> & { phrase_id?: string }>) => {
    try {
      const s = await updateUserSettings({ report_phrases: next })
      setPhrases(s.report_phrases ?? [])
      setError(null)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [])

  const add = useCallback(
    (p: { title: string; text: string; section: SectionKey | null }) => save([...phrases, p]),
    [phrases, save],
  )
  const remove = useCallback(
    (phraseId: string) => save(phrases.filter((p) => p.phrase_id !== phraseId)),
    [phrases, save],
  )
  return { phrases, loaded, error, add, remove }
}

/** Small "Hazır metin" menu next to a report section heading. */
export function PhraseMenu({
  section,
  sectionLabel,
  currentText,
  api,
  onInsert,
}: {
  section: SectionKey
  sectionLabel: string
  currentText: string
  api: ReportPhrasesApi
  onInsert: (text: string) => void
}) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [onlyHere, setOnlyHere] = useState(true)
  const [busy, setBusy] = useState(false)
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

  const list = useMemo(() => phrasesForSection(api.phrases, section, query), [api.phrases, section, query])
  const canSave = currentText.trim().length > 0 && api.phrases.length < MAX_PHRASES

  const startSave = () => {
    setTitle(currentText.trim().split(/[.\n]/)[0].slice(0, 60))
    setOnlyHere(true)
    setSaving(true)
  }

  const confirmSave = async () => {
    if (!title.trim()) return
    setBusy(true)
    const ok = await api.add({ title: title.trim(), text: currentText.trim(), section: onlyHere ? section : null })
    setBusy(false)
    if (ok) setSaving(false)
  }

  return (
    <div ref={box} className="relative ml-auto">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v)
          setSaving(false)
          setQuery('')
        }}
        aria-expanded={open}
        aria-label={t('readingRoom.phrases.openFor', { section: sectionLabel })}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition hover:bg-teal-50 hover:text-teal-700"
      >
        <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
        {t('readingRoom.phrases.button')}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t('readingRoom.phrases.title')}
          className="absolute right-0 z-30 mt-1 w-80 rounded-xl bg-white p-3 text-left shadow-lg ring-1 ring-slate-200"
        >
          {saving ? (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-slate-700">{t('readingRoom.phrases.saveTitle')}</p>
              <label className="block text-xs text-slate-500">
                {t('readingRoom.phrases.name')}
                <input
                  autoFocus
                  value={title}
                  maxLength={60}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void confirmSave()
                    }
                  }}
                  className="mt-1 block w-full rounded-md border-0 px-2 py-1.5 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
                />
              </label>
              <p className="line-clamp-3 rounded-md bg-slate-50 px-2 py-1.5 text-xs text-slate-600">{currentText.trim()}</p>
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={onlyHere} onChange={(e) => setOnlyHere(e.target.checked)} />
                {t('readingRoom.phrases.onlyHere', { section: sectionLabel })}
              </label>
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
                  disabled={!title.trim() || busy}
                  onClick={() => void confirmSave()}
                  className="rounded-md bg-teal-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {api.phrases.length > 5 ? (
                <label className="mb-2 flex items-center gap-2 rounded-md px-2 py-1 ring-1 ring-slate-200">
                  <Search className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('readingRoom.phrases.search')}
                    aria-label={t('readingRoom.phrases.search')}
                    className="w-full border-0 bg-transparent p-0 text-xs focus:ring-0"
                  />
                </label>
              ) : null}
              {!api.loaded ? (
                <p className="px-1 py-2 text-xs text-slate-400">{t('common.loading')}</p>
              ) : list.length ? (
                <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                  {list.map((p) => (
                    <li key={p.phrase_id} className="group flex items-start gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onInsert(p.text)
                          setOpen(false)
                        }}
                        className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left transition hover:bg-teal-50"
                      >
                        <span className="block truncate text-xs font-semibold text-slate-800">{p.title}</span>
                        <span className="block truncate text-[11px] text-slate-500">{p.text}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.remove(p.phrase_id)}
                        aria-label={t('readingRoom.phrases.delete', { title: p.title })}
                        title={t('common.delete')}
                        className="mt-1 rounded p-1 text-slate-300 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 focus:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-1 py-2 text-xs leading-relaxed text-slate-500">
                  {query ? t('readingRoom.phrases.noMatch') : t('readingRoom.phrases.empty')}
                </p>
              )}
              {api.error ? <p className="mt-1 px-1 text-[11px] text-rose-600">{api.error}</p> : null}
              <button
                type="button"
                disabled={!canSave}
                onClick={startSave}
                title={api.phrases.length >= MAX_PHRASES ? t('readingRoom.phrases.full', { max: MAX_PHRASES }) : undefined}
                className="mt-2 flex w-full items-center gap-1.5 rounded-md border-t border-slate-100 px-2 pt-2 text-xs font-medium text-teal-700 transition hover:text-teal-800 disabled:cursor-not-allowed disabled:text-slate-300"
              >
                <BookmarkPlus className="h-3.5 w-3.5" aria-hidden />
                {t('readingRoom.phrases.saveCurrent')}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
