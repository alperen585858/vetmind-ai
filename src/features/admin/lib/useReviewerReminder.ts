import { useCallback, useState } from 'react'
import { remindReviewer } from '../../../shared/api'
import { presentApiError } from '../../../shared/lib/apiErrors'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { VetCase } from '../../../shared/types'

export type RemindState = 'idle' | 'busy' | 'sent'

/** Clinic owner "Remind radiologist" action, shared by My team and the dashboard. */
export function useReviewerReminder() {
  const { pushToast } = useApp()
  const { t } = useLocale()
  // Cases reminded in this visit (the backend allows one reminder per case per hour).
  const [reminded, setReminded] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState<string | null>(null)

  const remind = useCallback(
    async (c: VetCase, reviewerName: string) => {
      setBusy(c.id)
      try {
        await remindReviewer(c.id)
        setReminded((s) => new Set(s).add(c.id))
        pushToast({ tone: 'success', title: t('team.reminderSent', { name: reviewerName }), body: c.patient.name })
      } catch (err) {
        const { message, code } = presentApiError(err, t)
        if (code === 'reminder_recent') setReminded((s) => new Set(s).add(c.id))
        pushToast({ tone: code === 'reminder_recent' ? 'info' : 'error', title: t('team.remind'), body: message })
      } finally {
        setBusy(null)
      }
    },
    [pushToast, t],
  )

  const stateOf = useCallback(
    (caseId: string): RemindState => (busy === caseId ? 'busy' : reminded.has(caseId) ? 'sent' : 'idle'),
    [busy, reminded],
  )

  return { remind, stateOf }
}
