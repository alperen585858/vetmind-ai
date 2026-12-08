import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { VetCase } from '../../shared/types'
import { BackendUnavailableError, getBackendCase, pageBackendCases } from '../../shared/api'
import { canonicalizeCaseId } from '../../shared/lib/caseId'
import { mergeBackendCases, recordToVetCase, summaryToVetCase } from '../../shared/lib/caseMapper'
import { SESSION_RESET_EVENT } from '../../shared/auth/AuthContext'

type CaseContextValue = {
  cases: VetCase[]
  getCase: (id: string) => VetCase | undefined
  addCase: (c: VetCase) => void
  updateCase: (id: string, patch: Partial<VetCase> | ((c: VetCase) => Partial<VetCase>)) => void
  removeCase: (id: string) => void
  refreshBackendCases: () => Promise<{ ok: boolean; count: number; error?: string }>
  /** Visible cases on the server (may exceed ``cases.length`` when capped); null before the first load. */
  backendTotal: number | null
  hydrateBackendCase: (caseId: string) => Promise<VetCase | null>
  backendSyncing: boolean
}

const Ctx = createContext<CaseContextValue | null>(null)

/** Rows per request while filling the store (newest first). */
export const CASE_PAGE_SIZE = 250
/** The store keeps at most this many cases; older ones are reached through server search. */
export const CASE_STORE_CAP = 5000

/** Merge one page without dropping backend cases that are simply on a later page. */
export function mergePage(local: VetCase[], page: VetCase[]): VetCase[] {
  const ids = new Set(page.map((c) => c.id))
  return mergeBackendCases(local, [...page, ...local.filter((c) => c.fromBackend && !ids.has(c.id))])
}

export function CaseProvider({ children }: { children: ReactNode }) {
  // Cases come only from the backend (demo set: VETMIND_DEMO_SEED / scripts/seed_demo.py).
  const [cases, setCases] = useState<VetCase[]>([])
  const [backendSyncing, setBackendSyncing] = useState(false)
  const [backendTotal, setBackendTotal] = useState<number | null>(null)
  // Several screens refresh on mount: only the newest refresh may write pages.
  const generation = useRef(0)

  useEffect(() => {
    const onReset = () => {
      generation.current += 1
      setCases([])
      setBackendTotal(null)
    }
    window.addEventListener(SESSION_RESET_EVENT, onReset)
    return () => window.removeEventListener(SESSION_RESET_EVENT, onReset)
  }, [])

  const updateCase = useCallback<CaseContextValue['updateCase']>((id, patch) => {
    setCases((all) => all.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)))
  }, [])

  const removeCase = useCallback<CaseContextValue['removeCase']>((id) => {
    setCases((all) => all.filter((c) => c.id !== id && c.backendCaseId !== id))
  }, [])

  const addCase = useCallback<CaseContextValue['addCase']>((c) => {
    setCases((all) => [c, ...all.filter((x) => x.id !== c.id)])
  }, [])

  const refreshBackendCases = useCallback(async () => {
    const gen = ++generation.current
    setBackendSyncing(true)
    try {
      // Newest first, one page at a time: the first page is on screen at once, the rest
      // follow. The server pages and scopes in SQL, so no request carries every case.
      const loaded: VetCase[] = []
      let total = 0
      for (let offset = 0; offset < CASE_STORE_CAP; offset += CASE_PAGE_SIZE) {
        const page = await pageBackendCases({ limit: CASE_PAGE_SIZE, offset, sort: 'created_desc' })
        if (gen !== generation.current) return { ok: true, count: loaded.length }
        const mapped = page.items.map(summaryToVetCase)
        loaded.push(...mapped)
        total = page.total
        const done = page.items.length < CASE_PAGE_SIZE || loaded.length >= total
        const capped = !done && offset + CASE_PAGE_SIZE >= CASE_STORE_CAP
        // Last page of a complete load: a plain merge also drops cases deleted on the server.
        setCases((local) => (done ? mergeBackendCases(local, loaded) : mergePage(local, mapped)))
        setBackendTotal(total)
        if (done || capped) break
      }
      return { ok: true, count: loaded.length }
    } catch (err) {
      const error =
        err instanceof BackendUnavailableError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Backend sync failed'
      return { ok: false, count: 0, error }
    } finally {
      if (gen === generation.current) setBackendSyncing(false)
    }
  }, [])

  const hydrateBackendCase = useCallback(async (caseId: string) => {
    try {
      const record = await getBackendCase(canonicalizeCaseId(caseId))
      const mapped = recordToVetCase(record)
      setCases((all) => {
        const prev = all.find((c) => c.id === mapped.id || c.backendCaseId === mapped.id)
        // The full record has no reviewer name (#77); keep the one from the list.
        if (prev?.assignedReviewerName && prev.assignedReviewerId === mapped.assignedReviewerId) {
          mapped.assignedReviewerName = prev.assignedReviewerName
        }
        const without = all.filter((c) => c.id !== mapped.id && c.backendCaseId !== mapped.id)
        return [mapped, ...without]
      })
      return mapped
    } catch {
      return null
    }
  }, [])

  const getCase = useCallback<CaseContextValue['getCase']>(
    (id) => {
      const key = canonicalizeCaseId(id)
      const upperNo = id.trim().toUpperCase()
      return cases.find(
        (c) =>
          c.id === id ||
          c.backendCaseId === id ||
          c.id === key ||
          c.backendCaseId === key ||
          c.no === upperNo ||
          c.no === id,
      )
    },
    [cases],
  )

  const value = useMemo<CaseContextValue>(
    () => ({
      cases,
      getCase,
      addCase,
      updateCase,
      removeCase,
      refreshBackendCases,
      hydrateBackendCase,
      backendSyncing,
      backendTotal,
    }),
    [cases, getCase, addCase, updateCase, removeCase, refreshBackendCases, hydrateBackendCase, backendSyncing, backendTotal],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useCases() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useCases, CaseProvider içinde kullanılmalı')
  return v
}
