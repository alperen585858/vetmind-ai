import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { replyCaseInfoRequest } from '../../shared/api'
import type { QuestionItem } from '../../shared/api/questions'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { studyLabel } from '../../shared/lib/displayClean'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { fromBackendSpecies } from '../../shared/lib/patientLib'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { Button } from '../../shared/ui/Button'
import { Card } from '../../shared/ui/Card'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'

export function QuestionCard({ question: q, onAnswered }: { question: QuestionItem; onAnswered: () => void }) {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const toExpert = q.to_role === 'expert'
  const asker = q.mine
    ? t('questions.you')
    : q.from_name || t(q.from_role === 'expert' ? 'cases.detail.roleExpert' : 'cases.detail.roleVet')
  const replyId = `reply-${q.request_id}`

  const send = async () => {
    setBusy(true)
    try {
      await replyCaseInfoRequest(q.case_id, q.request_id, reply.trim())
      pushToast({ tone: 'success', title: t('questions.replySent') })
      onAnswered()
    } catch (e) {
      // The text stays in the box.
      pushToast({ tone: 'error', title: t('questions.replyFailed'), body: toastErrorBody(e, t) })
      setBusy(false)
    }
  }

  return (
    <li data-testid="question">
      <Card className="space-y-3 p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <SpeciesIcon3D species={fromBackendSpecies(q.species)} size={40} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-navy-900">{q.patient_name}</p>
            <p className="truncate text-sm text-slate-600">{studyLabel(t, q.modality, q.anatomical_region)}</p>
          </div>
          <LocalizedLink
            to={`/vakalar/${q.case_id}`}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-teal-700 hover:underline"
          >
            {t('questions.openCase')} <ArrowRight className="h-4 w-4" aria-hidden />
          </LocalizedLink>
        </div>

        <div>
          <p className="text-xs text-slate-500">
            {asker} · {fmtDateTimeLocal(q.created_at, locale)}
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words text-[15px] text-navy-900">{q.body}</p>
        </div>

        {q.reply ? (
          <div className="rounded-xl bg-teal-50 px-4 py-3" data-testid="question-reply">
            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-teal-800">
              {t(toExpert ? 'questions.expertReply' : 'questions.vetReply')}
              {q.answered_at ? <span className="font-normal">{fmtDateTimeLocal(q.answered_at, locale)}</span> : null}
              {q.new_answer_notice ? (
                <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] text-white">{t('questions.new')}</span>
              ) : null}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-[15px] text-navy-900">{q.reply}</p>
          </div>
        ) : null}

        {q.state === 'closed' && !q.reply ? <p className="text-sm text-slate-600">{t('questions.closed')}</p> : null}

        {q.state === 'for_me' ? (
          <div className="space-y-2">
            <label htmlFor={replyId} className="block text-sm font-medium text-navy-900">
              {t('questions.yourReply')}
            </label>
            <textarea
              id={replyId}
              className="input min-h-[72px] text-sm"
              value={reply}
              maxLength={4000}
              onChange={(e) => setReply(e.target.value)}
            />
            <Button disabled={busy || !reply.trim()} onClick={() => void send()}>
              {t('questions.sendReply')}
            </Button>
          </div>
        ) : null}
      </Card>
    </li>
  )
}
