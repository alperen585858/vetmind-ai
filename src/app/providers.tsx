import type { ReactNode } from 'react'
import { AuthProvider } from '../shared/auth/AuthContext'
import { CaseProvider } from '../features/cases/CaseStore'
import { KbSourcesProvider } from '../features/rag-admin/KbSourcesContext'
import { ToastProvider } from '../shared/ui/ToastContext'
import { AppStateProvider } from '../shared/shell/AppContext'
import { useMergedAppState } from './useApp'
import { PagePartsProvider } from '../shared/shell/PageParts'
import { PAGE_PARTS } from './pageParts'

function MergedAppState({ children }: { children: ReactNode }) {
  const value = useMergedAppState()
  return <AppStateProvider value={value}>{children}</AppStateProvider>
}

/** Composition root: feature providers nested here, not inside shared. */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <CaseProvider>
        <KbSourcesProvider>
          <ToastProvider>
            <MergedAppState>
              <PagePartsProvider parts={PAGE_PARTS}>{children}</PagePartsProvider>
            </MergedAppState>
          </ToastProvider>
        </KbSourcesProvider>
      </CaseProvider>
    </AuthProvider>
  )
}
