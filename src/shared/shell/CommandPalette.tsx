import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FolderOpen, Loader2, PawPrint, Search } from 'lucide-react'
import { pageBackendCases, searchPatients } from '../api'
import { caseStatusFromLifecycle, speciesFromBackend } from '../lib/caseMapper'
import { fmtDate } from '../lib/format'
import { speciesLabel } from '../lib/patientLabels'
import { statusLabel } from '../ui/StatusBadge'
import { useLocalizedNavigate } from '../hooks/useLocalizedNavigate'
import type { Role } from '../types'
import { useApp } from './AppContext'
import { useLocale } from './LocaleContext'
import { menuItems } from './menu'

/** Roles that open case and patient pages; the admin searches only the menu. */
const RECORD_ROLES: ReadonlySet<Role> = new Set(['vet', 'expert', 'clinic_owner'])
const MIN_QUERY = 2
const DEBOUNCE_MS = 250
const PER_GROUP = 5

type Group = 'pages' | 'cases' | 'patients'
type Result = { id: string; group: Group; to: string; label: string; detail?: string; icon: ReactNode }
type Remote = { query: string; cases: Result[]; patients: Result[]; failed: boolean }

const fold = (text: string) => text.toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '')

/**
 * Search from anywhere (Cmd+K / Ctrl+K): the pages of the role's menu, and for clinic roles the
 * cases and patients the server lets this account see (the same list endpoints, same clinic scope).
 */
export default function CommandPalette({ onClose }: { onClose: () => void }) {
  const { role } = useApp()
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [remote, setRemote] = useState<Remote>({ query: '', cases: [], patients: [], failed: false })

  const term = query.trim()
  const searchRecords = !!role && RECORD_ROLES.has(role) && term.length >= MIN_QUERY
  const loading = searchRecords && remote.query !== term

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    inputRef.current?.focus()
    return () => {
      document.body.style.overflow = overflow
      previous?.focus?.()
    }
  }, [])

  useEffect(() => {
    if (!searchRecords) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => {
      const cases = pageBackendCases({ limit: PER_GROUP, q: term, signal: ctrl.signal }).then((page) =>
        page.items.map<Result>((c) => ({
          id: `case:${c.case_id}`,
          group: 'cases',
          to: `/vakalar/${c.case_id}`,
          label: c.patient_name || c.case_id,
          detail: [
            speciesLabel(speciesFromBackend(c.species), t),
            statusLabel(caseStatusFromLifecycle(c.status), t),
            fmtDate(c.created_at, locale),
          ].join(' · '),
          icon: <FolderOpen className="h-4 w-4" aria-hidden />,
        })),
      )
      const patients = searchPatients(term, { signal: ctrl.signal }).then((items) =>
        items.slice(0, PER_GROUP).map<Result>((p) => ({
          id: `patient:${p.patient_id}`,
          group: 'patients',
          to: `/hastalar/${p.patient_id}`,
          label: p.name,
          detail: [speciesLabel(speciesFromBackend(p.species), t), p.breed, p.clinic_patient_no].filter(Boolean).join(' · '),
          icon: <PawPrint className="h-4 w-4" aria-hidden />,
        })),
      )
      void Promise.allSettled([cases, patients]).then(([c, p]) => {
        if (ctrl.signal.aborted) return
        setRemote({
          query: term,
          cases: c.status === 'fulfilled' ? c.value : [],
          patients: p.status === 'fulfilled' ? p.value : [],
          failed: c.status === 'rejected' && p.status === 'rejected',
        })
      })
    }, DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [searchRecords, term, t, locale])

  const results = useMemo(() => {
    const needle = fold(term)
    const pages = (role ? menuItems(role, t) : [])
      .filter((item) => !needle || fold(item.label).includes(needle))
      .map<Result>((item) => ({ id: `page:${item.to}`, group: 'pages', to: item.to, label: item.label, icon: item.icon }))
    const fresh = searchRecords && remote.query === term
    return [...pages, ...(fresh ? remote.cases : []), ...(fresh ? remote.patients : [])]
  }, [role, t, term, searchRecords, remote])

  const current = Math.min(active, Math.max(results.length - 1, 0))
  const optionId = (i: number) => `${listId}-${i}`

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' })
  })

  const open = (result: Result) => {
    onClose()
    nav(result.to)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'Escape':
        event.preventDefault()
        onClose()
        return
      case 'Tab':
        event.preventDefault() // the input is the only stop; arrows move through the results
        return
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()
        if (!results.length) return
        setActive((current + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length)
        return
      case 'Enter':
        if (results[current]) {
          event.preventDefault()
          open(results[current])
        }
    }
  }

  const groupTitle: Record<Group, string> = {
    pages: t('topbar.searchPages'),
    cases: t('topbar.searchCases'),
    patients: t('topbar.searchPatients'),
  }
  const status = loading
    ? t('topbar.searchLoading')
    : remote.failed && searchRecords
      ? t('topbar.searchFailed')
      : !results.length
        ? t('topbar.searchEmpty')
        : t('topbar.searchCount', { count: results.length })

  const dialog = (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh]" role="presentation" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-navy-950/40" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('topbar.search')}
        className="relative flex max-h-[70dvh] w-full max-w-xl animate-fade-up flex-col overflow-hidden rounded-xl bg-white shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4">
          {loading ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-400" aria-hidden />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={results.length ? optionId(current) : undefined}
            aria-label={t('topbar.search')}
            placeholder={role && RECORD_ROLES.has(role) ? t('topbar.searchPlaceholder') : t('topbar.searchPagesPlaceholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            className="min-h-12 w-full bg-transparent text-sm text-navy-900 outline-none placeholder:text-slate-400"
          />
          <kbd className="hidden rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-500 sm:inline">Esc</kbd>
        </div>
        <div id={listId} role="listbox" aria-label={t('topbar.search')} className="min-h-0 overflow-y-auto py-2">
          {results.map((result, i) => (
            <div key={result.id} role="presentation">
              {(i === 0 || results[i - 1].group !== result.group) && (
                <p role="presentation" className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {groupTitle[result.group]}
                </p>
              )}
              <div
                id={optionId(i)}
                role="option"
                aria-selected={i === current}
                onMouseMove={() => i !== current && setActive(i)}
                onClick={() => open(result)}
                className={`mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm ${
                  i === current ? 'bg-teal-50 text-navy-900' : 'text-navy-700'
                }`}
              >
                <span className="shrink-0 text-slate-500">{result.icon}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{result.label}</span>
                {result.detail && <span className="shrink-0 truncate text-xs text-slate-500">{result.detail}</span>}
              </div>
            </div>
          ))}
        </div>
        <p role="status" aria-live="polite" className="shrink-0 border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
          {status}
        </p>
      </div>
    </div>
  )
  return createPortal(dialog, document.body)
}
