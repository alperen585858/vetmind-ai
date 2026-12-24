import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { VetCase } from '../../shared/types'
import { getBackendCase } from '../../shared/api'
import { canonicalizeCaseId } from '../../shared/lib/caseId'
import { recordToVetCase } from '../../shared/lib/caseMapper'
import { SESSION_RESET_EVENT } from '../../shared/auth/AuthContext'

/**
 * Cases this browser session opened, created or changed (#368). Lists, counts and dashboards
 * ask the server; nothing here loads every case. A screen that needs a case it does not find
 * here loads it with ``hydrateBackendCase``.
 */
type CaseContextValue = {
  cases: VetCase[]
  getCase: (id: string) => VetCase | undefined
  addCase: (c: VetCase) => void
  updateCase: (id: string, patch: Partial<VetCase> | ((c: VetCase) => Partial<VetCase>)) => void
  removeCase: (id: string) => void
  /** Null when it could not be loaded; `onError` tells why (not found, or the server is away). */
  hydrateBackendCase: (caseId: string, onError?: (err: unknown) => void) => Promise<VetCase | null>
}

const Ctx = createContext<CaseContextValue | null>(null)

export function CaseProvider({ children }: { children: ReactNode }) {
  const [cases, setCases] = useState<VetCase[]>([])

  useEffect(() => {
    const onReset = () => setCases([])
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

  const hydrateBackendCase = useCallback<CaseContextValue['hydrateBackendCase']>(async (caseId, onError) => {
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
    } catch (err) {
      onError?.(err)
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
      hydrateBackendCase,
    }),
    [cases, getCase, addCase, updateCase, removeCase, hydrateBackendCase],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useCases() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useCases, CaseProvider içinde kullanılmalı')
  return v
}
