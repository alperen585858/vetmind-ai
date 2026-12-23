import { useEffect, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../shared/ui/Card'
import { Button } from '../../shared/ui/Button'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { USERS } from '../../shared/demo/users'
import {
  appendCaseClinicalNote,
  closeCaseInfoRequest,
  createCaseInfoRequest,
  getBackendCase,
  replyCaseInfoRequest,
} from '../../shared/api'
import type { BackendCaseRecord, VetCase } from '../../shared/types'

/** The vet <-> radiologist channel of one case (#70): questions with their answers, and added information. */
export function CaseMessages({ c }: { c: VetCase }) {
  const { role, pushToast, hydrateBackendCase } = useApp()
  const { t, locale } = useLocale()
  const isExpert = role === 'expert'
  const caseKey = c.backendCaseId || c.id
  const canMessage = (isExpert || role === 'vet' || role === 'clinic_owner') && c.fromBackend && caseKey.startsWith('case-')
  const [msg, setMsg] = useState('')
  const [replyDraft, setReplyDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState<(Pick<BackendCaseRecord, 'info_requests' | 'clinical_notes_log'> & { caseKey: string }) | null>(null)
  // A failed load keeps what this case already showed, never another case's questions.
  const backendExtras = loaded?.caseKey === caseKey ? loaded : null
  const [failedCase, setFailedCase] = useState<string | null>(null)
  const loadFailed = failedCase === caseKey
  const [extrasTick, setExtrasTick] = useState(0)

  useEffect(() => {
    if (!c.fromBackend || !caseKey.startsWith('case-')) return
    let cancelled = false
    void getBackendCase(caseKey)
      .then((rec) => {
        if (cancelled) return
        setFailedCase(null)
        setLoaded({
          caseKey,
          info_requests: rec.info_requests,
          clinical_notes_log: rec.clinical_notes_log,
        })
      })
      .catch(() => {
        if (!cancelled) setFailedCase(caseKey)
      })
    return () => {
      cancelled = true
    }
  }, [caseKey, c.fromBackend, extrasTick])

  const refresh = async () => {
    if (caseKey.startsWith('case-')) await hydrateBackendCase(caseKey)
    setExtrasTick((t) => t + 1)
  }

  const addNote = async () => {
    if (!msg.trim() || !caseKey.startsWith('case-')) return
    setBusy(true)
    try {
      await appendCaseClinicalNote(caseKey, msg.trim())
      setMsg('')
      pushToast({ tone: 'success', title: t('cases.detail.toastNoteAdded') })
      await refresh()
    } catch (e) {
      pushToast({ tone: 'error', title: t('cases.detail.toastNoteFailed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }

  const roleLabel = (role: string) => {
    if (role === 'expert') return t('cases.detail.roleExpert')
    if (role === 'vet' || role === 'clinic_owner') return t('cases.detail.roleVet')
    return role
  }
  // Who wrote a note (#68): stored name, else the demo persona for demo accounts, else the
  // e-mail's local part. Never "anonymous" or a raw e-mail address.
  const noteAuthor = (n: { author_name?: string | null; author_subject: string; author_role: string }) => {
    if (n.author_name?.trim()) return n.author_name.trim()
    const persona = USERS[n.author_role as keyof typeof USERS]
    if (persona && (n.author_subject.endsWith('@demo.local') || n.author_subject === 'anonymous')) return persona.name
    return n.author_subject.split('@')[0]
  }

  const statusLabel = (status: string) => {
    if (status === 'OPEN') return t('cases.detail.statusOpen')
    if (status === 'ANSWERED') return t('cases.detail.statusAnswered')
    if (status === 'CLOSED') return t('cases.detail.statusClosed')
    return status
  }

  // The vet <-> radiologist channel (#70): a vet always asks the radiologist, a radiologist the vet.
  const askInfo = async () => {
    if (!msg.trim() || !caseKey.startsWith('case-')) return
    const target = isExpert ? 'vet' : 'expert'
    setBusy(true)
    try {
      await createCaseInfoRequest(caseKey, {
        body: msg.trim(),
        to_role: target,
      })
      setMsg('')
      pushToast({
        tone: 'info',
        title:
          target === 'expert'
            ? t('cases.detail.toastExpertQuestionSent')
            : t('cases.detail.toastInfoRequestOpened'),
      })
      await refresh()
    } catch (e) {
      pushToast({ tone: 'error', title: t('cases.detail.toastRequestFailed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }

  if (!canMessage) return null
  const notesLog = backendExtras?.clinical_notes_log || []
  const requests = backendExtras?.info_requests || []

  return (
    <Card>
        <CardHeader
          title={isExpert ? t('summaryTab.msgTitleExpert') : t('summaryTab.msgTitleVet')}
          subtitle={isExpert ? t('summaryTab.msgHintExpert') : t('summaryTab.msgHintVet')}
          icon={<MessageCircle className="h-5 w-5" />}
        />
        <div className="space-y-4 px-5 pb-5" data-testid="clinical-notes">
          <textarea
            className="input min-h-[72px] text-sm"
            data-testid="case-message-input"
            aria-label={isExpert ? t('summaryTab.msgTitleExpert') : t('summaryTab.msgTitleVet')}
            value={msg}
            onChange={(e) => setMsg(e.target.value)}
            placeholder={isExpert ? t('summaryTab.msgPlaceholderExpert') : t('summaryTab.msgPlaceholderVet')}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" data-testid="info-request-send" disabled={busy || !msg.trim()} onClick={() => void askInfo()}>
              {t('summaryTab.ask')}
            </Button>
            <Button size="sm" variant="secondary" data-testid="clinical-note-save" disabled={busy || !msg.trim()} onClick={() => void addNote()}>
              {t('summaryTab.addInfo')}
            </Button>
          </div>

          {loadFailed ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
              {t('summaryTab.messagesFailed')}
              <button
                type="button"
                className="min-h-9 font-semibold underline"
                data-testid="case-messages-retry"
                onClick={() => setExtrasTick((n) => n + 1)}
              >
                {t('common.retry')}
              </button>
            </p>
          ) : null}

          {requests.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500">{t('summaryTab.questions')}</p>
              <ul className="space-y-2 text-xs">
                {(backendExtras?.info_requests || []).map((r) => (
                  <li key={r.request_id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    <p className="font-medium text-navy-900">
                      {t('cases.detail.requestMeta', {
                        status: statusLabel(r.status),
                        role: roleLabel(r.to_role),
                      })}
                    </p>
                    <p className="mt-0.5 text-navy-900">{r.body}</p>
                    {r.reply ? <p className="text-teal-800">{t('cases.detail.replyLabel')} {r.reply}</p> : null}
                    {r.status === 'OPEN' && (
                      <div className="mt-2 flex flex-wrap items-end gap-2">
                        <input
                          className="input flex-1 text-sm"
                          placeholder={t('cases.detail.replyPlaceholder')}
                          value={replyDraft[r.request_id] || ''}
                          onChange={(e) => setReplyDraft((prev) => ({ ...prev, [r.request_id]: e.target.value }))}
                        />
                        <Button
                          size="sm"
                          disabled={busy || !(replyDraft[r.request_id] || '').trim()}
                          onClick={() =>
                            void replyCaseInfoRequest(caseKey, r.request_id, replyDraft[r.request_id].trim())
                              .then(() => refresh())
                              .then(() => pushToast({ tone: 'success', title: t('cases.detail.toastReplySaved') }))
                              .catch((e) =>
                                pushToast({
                                  tone: 'error',
                                  title: t('cases.detail.toastReplyFailed'),
                                  body: toastErrorBody(e, t),
                                }),
                              )
                          }
                        >
                          {t('cases.detail.reply')}
                        </Button>
                      </div>
                    )}
                    {(r.status === 'ANSWERED' || r.status === 'OPEN') && (
                      <button
                        type="button"
                        className="mt-1 text-teal-700 hover:underline"
                        onClick={() =>
                          void closeCaseInfoRequest(caseKey, r.request_id)
                            .then(() => refresh())
                            .then(() => pushToast({ tone: 'info', title: t('cases.detail.toastRequestClosed') }))
                            .catch((e) =>
                              pushToast({ tone: 'error', title: t('cases.detail.toastCloseFailed'), body: toastErrorBody(e, t) }),
                            )
                        }
                      >
                        {t('cases.detail.closeRequest')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {notesLog.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500">{t('summaryTab.addedInfo')}</p>
              <ul className="max-h-48 space-y-2 overflow-y-auto">
                {notesLog.map((n) => (
                  <li key={n.note_id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2" data-testid="clinical-note">
                    <p className="whitespace-pre-wrap text-sm text-navy-900">{n.body}</p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {noteAuthor(n)} · {roleLabel(n.author_role)} · {fmtDateTimeLocal(n.created_at, locale)}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Card>
  )
}
