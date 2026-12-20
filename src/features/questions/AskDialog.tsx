import { useEffect, useState } from 'react'
import { createCaseInfoRequest, pageBackendCases } from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { studyLabel } from '../../shared/lib/displayClean'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { BackendCaseSummary } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Modal } from '../../shared/ui/Modal'

const SHOWN = 6

/** A question always belongs to a case: pick the patient, then write. */
export function AskDialog({ toRole, onClose, onSent }: { toRole: 'vet' | 'expert'; onClose: () => void; onSent: () => void }) {
  const { t } = useLocale()
  const { pushToast } = useApp()
  const [search, setSearch] = useState('')
  const [cases, setCases] = useState<BackendCaseSummary[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [picked, setPicked] = useState<BackendCaseSummary | null>(null)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const c = new AbortController()
    const timer = window.setTimeout(
      () => {
        pageBackendCases({ limit: SHOWN * 2, sort: 'created_desc', q: search.trim() || undefined, signal: c.signal })
          .then((page) => {
            setCases(page.items.filter((x) => x.status !== 'cancelled').slice(0, SHOWN))
            setFailed(false)
          })
          .catch(() => {
            if (!c.signal.aborted) setFailed(true)
          })
      },
      search ? 250 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      c.abort()
    }
  }, [search, attempt])

  const send = async () => {
    if (!picked) return
    setBusy(true)
    try {
      await createCaseInfoRequest(picked.case_id, { body: body.trim(), to_role: toRole })
      pushToast({ tone: 'success', title: t(toRole === 'expert' ? 'questions.sentToExpert' : 'questions.sentToVet') })
      onSent()
    } catch (e) {
      pushToast({ tone: 'error', title: t('questions.sendFailed'), body: toastErrorBody(e, t) })
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t(toRole === 'expert' ? 'questions.askExpert' : 'questions.askVet')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={busy || !picked || !body.trim()} onClick={() => void send()}>
            {t('common.send')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {picked ? (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-teal-50 px-4 py-2">
            <p className="min-w-0 text-sm text-navy-900">
              <span className="font-semibold">{picked.patient_name}</span>
              <span className="text-slate-600"> · {studyLabel(t, picked.modality, picked.anatomical_region)}</span>
            </p>
            <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
              {t('questions.changeCase')}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <label htmlFor="ask-case" className="block text-sm font-medium text-navy-900">
              {t('questions.whichPatient')}
            </label>
            <input
              id="ask-case"
              className="input text-sm"
              value={search}
              placeholder={t('questions.searchPatient')}
              onChange={(e) => setSearch(e.target.value)}
            />
            {failed ? (
              <div role="alert" className="flex items-center justify-between gap-3 text-sm text-rose-700">
                {t('questions.casesFailed')}
                <Button size="sm" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : cases === null ? (
              <p role="status" className="text-sm text-slate-600">{t('common.loading')}</p>
            ) : cases.length === 0 ? (
              <p role="status" className="text-sm text-slate-600">{t('questions.noCase')}</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-inset ring-slate-200">
                {cases.map((c) => (
                  <li key={c.case_id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm hover:bg-slate-50"
                      onClick={() => setPicked(c)}
                    >
                      <span className="truncate font-semibold text-navy-900">{c.patient_name}</span>
                      <span className="shrink-0 text-slate-600">{studyLabel(t, c.modality, c.anatomical_region)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="space-y-2">
          <label htmlFor="ask-body" className="block text-sm font-medium text-navy-900">
            {t('questions.yourQuestion')}
          </label>
          <textarea
            id="ask-body"
            className="input min-h-[96px] text-sm"
            value={body}
            maxLength={4000}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
      </div>
    </Modal>
  )
}
