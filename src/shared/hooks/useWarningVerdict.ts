import { useCallback } from 'react'
import { setWarningVerdict } from '../api/reports'
import { useApp } from '../shell/AppContext'
import { useLocale } from '../shell/LocaleContext'
import type { VetCase } from '../types'
import type { WarningVerdict } from '../ui/GroundingWarnings'

/** Lets a radiologist mark a draft warning useful / wrong; undefined when they can't (no
 *  backend draft, approved report, or not a reviewer). */
export function useWarningVerdict(c: VetCase | undefined): ((raw: string, verdict: WarningVerdict | null) => void) | undefined {
  const { role, updateCase, pushToast } = useApp()
  const { t } = useLocale()
  const draft = c?.backendDraft
  const caseId = c?.backendCaseId
  const localId = c?.id
  const onVerdict = useCallback(
    (raw: string, verdict: WarningVerdict | null) => {
      if (!caseId || !localId) return
      void setWarningVerdict(caseId, raw, verdict)
        .then((report) => updateCase(localId, { backendDraft: report }))
        .catch(() => pushToast({ tone: 'warning', title: t('kb.groundingVerdictFailed') }))
    },
    [caseId, localId, pushToast, t, updateCase],
  )
  const canJudge =
    (role === 'expert' || role === 'admin') && Boolean(caseId) && Boolean(draft) && !draft?.immutable && draft?.status !== 'approved'
  return canJudge ? onVerdict : undefined
}
