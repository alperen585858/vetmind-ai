import { useEffect, useState } from 'react'
import { Loader2, UserRoundCog } from 'lucide-react'
import { getAssignableReviewers, reassignCase } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import { fmtDate } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { BackendCaseRecord } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Modal } from '../../shared/ui/Modal'

type Person = { email: string; display_name?: string | null; open_cases: number; away_until?: string | null }

const CLOSED = new Set(['onaylandi', 'reddedildi', 'iptal'])

/**
 * Whether the "change radiologist" control should be offered for this case. A radiologist may
 * only hand on a case that is theirs (or unassigned), the same rule the API applies.
 */
export function canReassign(
  role: string | null | undefined,
  status: string,
  fromBackend?: boolean,
  who?: { assignedTo?: string | null; me?: string | null },
): boolean {
  if (!fromBackend || CLOSED.has(status) || !['admin', 'clinic_owner', 'vet', 'expert'].includes(role ?? '')) return false
  if (role !== 'expert' || !who?.assignedTo) return true
  return who.assignedTo.toLowerCase() === (who.me ?? '').toLowerCase()
}

/** Small "Değiştir" button + dialog: pick another radiologist for an open case. */
export function ReassignReviewer({
  caseId,
  currentId,
  onDone,
  compact = false,
}: {
  caseId: string
  currentId?: string | null
  onDone?: (record: BackendCaseRecord) => void
  compact?: boolean
}) {
  const { pushToast } = useApp()
  const { t, locale } = useLocale()
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState<Person[] | null>(null)
  const [pick, setPick] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  // A failed list is not "nobody can take it": say so and offer a retry.
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open) return
    setPeople(null)
    setLoadError(null)
    void getAssignableReviewers(caseId)
      .then((list) => {
        // Whoever is on leave stays in the list, at its end, and is not picked by itself.
        const sorted = [...list.filter((p) => !p.away_until), ...list.filter((p) => p.away_until)]
        setPeople(sorted)
        setPick(sorted.find((p) => p.email !== currentId && !p.away_until)?.email ?? '')
      })
      .catch((err: unknown) => {
        setLoadError(err ?? new Error('load failed'))
        setPeople([])
      })
  }, [open, caseId, currentId, attempt])

  const save = async () => {
    if (!pick) return
    setBusy(true)
    try {
      const record = await reassignCase(caseId, pick, reason)
      pushToast({ tone: 'success', title: t('reassign.done') })
      setOpen(false)
      setReason('')
      onDone?.(record)
    } catch (err) {
      pushToast({ tone: 'error', title: t('reassign.title'), body: presentApiError(err, t).message })
    } finally {
      setBusy(false)
    }
  }

  const others = (people ?? []).filter((p) => p.email !== currentId)

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          compact
            ? 'inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-navy-800 ring-1 ring-inset ring-slate-300 transition hover:bg-slate-50'
            : 'ml-2 inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:underline'
        }
        title={t('reassign.title')}
      >
        <UserRoundCog className={compact ? 'h-3.5 w-3.5' : 'h-3.5 w-3.5'} aria-hidden />
        <span className={compact ? 'hidden sm:inline' : ''}>{currentId ? t('reassign.change') : t('reassign.assign')}</span>
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t('reassign.title')}
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              {t('reassign.cancel')}
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={!pick || busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {t('reassign.save')}
            </Button>
          </div>
        }
      >
        {people === null ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('reassign.loading')}
          </p>
        ) : loadError ? (
          <div role="alert" className="space-y-2 text-sm text-rose-700">
            <p>{t('reassign.loadFailed')}</p>
            <p className="text-xs text-slate-500">{presentApiError(loadError, t).message}</p>
            <Button size="sm" variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
              {t('common.retry')}
            </Button>
          </div>
        ) : others.length === 0 ? (
          <p className="text-sm text-slate-600">{t('reassign.none')}</p>
        ) : (
          <div className="space-y-4">
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-slate-700">{t('reassign.pick')}</legend>
              <ul className="space-y-2">
                {others.map((p) => (
                  <li key={p.email}>
                    <label
                      className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition ${
                        pick === p.email ? 'border-teal-500 bg-teal-50/60' : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="reassign-reviewer"
                        className="accent-teal-600"
                        checked={pick === p.email}
                        onChange={() => setPick(p.email)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-slate-900">{p.display_name || p.email}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {p.away_until ? t('team.awayUntil', { date: fmtDate(p.away_until, locale) }) : p.email}
                        </span>
                      </span>
                      <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                        {t('reassign.openCases', { count: p.open_cases })}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">{t('reassign.reason')}</span>
              <input
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                maxLength={280}
                placeholder={t('reassign.reasonPlaceholder')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <p className="text-xs text-slate-500">{t('reassign.note')}</p>
          </div>
        )}
      </Modal>
    </>
  )
}
