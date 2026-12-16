import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, ScanEye, Send } from 'lucide-react'
import { requestPeerReview, submitPeerReview, type PeerReviewScore } from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import type { VetCase } from '../../shared/types'
import { actorName } from '../../shared/lib/caseTimeline'
import { peerReviewView } from '../../shared/lib/peerReviewLib'

const SCORE_STYLE: Record<PeerReviewScore, string> = {
  agree: 'bg-emerald-50 text-emerald-800 ring-emerald-300',
  minor: 'bg-amber-50 text-amber-800 ring-amber-300',
  major: 'bg-rose-50 text-rose-800 ring-rose-300',
}

/**
 * Case page: the second radiologist scores the approved report; the clinic manager sees the
 * result or asks for a second read. Hidden from the referring vet (the API strips it too).
 */
export function PeerReviewPanel({ c, onChanged }: { c: VetCase; onChanged: () => void }) {
  const { t, locale } = useLocale()
  const { role, session, pushToast } = useApp()
  const [score, setScore] = useState<PeerReviewScore | null>(null)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const pr = c.peerReview
  const view = peerReviewView({ peerReview: pr, role, me: session?.email, approved: c.status === 'onaylandi' })
  const caseKey = c.backendCaseId || c.id
  if (view === 'none') return null

  const run = async (fn: () => Promise<unknown>, ok: string, fail: string) => {
    setBusy(true)
    try {
      await fn()
      pushToast({ tone: 'success', title: t(ok) })
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t(fail), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  const needsComment = score !== null && score !== 'agree'
  const ready = score !== null && (!needsComment || comment.trim().length >= 5)

  return (
    <section className="vm-fade-up rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-indigo-100">
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-indigo-700 ring-1 ring-indigo-100">
          <ScanEye className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-base font-semibold text-navy-900">{t('peerReview.title')}</p>
          {view === 'request' ? (
            <p className="mt-0.5 text-sm text-slate-600">{t('peerReview.requestHint')}</p>
          ) : pr ? (
            <p className="mt-0.5 text-xs text-slate-500">
              {t(pr.source === 'requested' ? 'peerReview.sourceRequested' : 'peerReview.sourceSampled')} ·{' '}
              {t('peerReview.reader', { name: actorName(pr.reviewer_id, t) })} · v{pr.report_version}
            </p>
          ) : null}
        </div>
        {view === 'request' ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            icon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanEye className="h-4 w-4" />}
            onClick={() => void run(() => requestPeerReview(caseKey), 'peerReview.requested', 'peerReview.requestFailed')}
          >
            {t('peerReview.request')}
          </Button>
        ) : null}
      </div>

      {view === 'waiting' ? <p className="mt-2 text-sm text-slate-600">{t('peerReview.waiting')}</p> : null}

      {view === 'result' && pr?.score ? (
        <div className="mt-3 space-y-1.5">
          <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${SCORE_STYLE[pr.score]}`}>
            {pr.score === 'agree' ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : <AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
            {t(`peerReview.score.${pr.score}`)}
          </span>
          {pr.comment ? <p className="text-sm text-slate-700">{pr.comment}</p> : null}
          <p className="text-xs text-slate-400">{fmtDateTimeLocal(pr.completed_at, locale)}</p>
        </div>
      ) : null}

      {view === 'score' ? (
        <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
          <p className="text-sm text-slate-600">{t('peerReview.scoreHint')}</p>
          <div role="radiogroup" aria-label={t('peerReview.title')} className="grid gap-2 sm:grid-cols-3">
            {(['agree', 'minor', 'major'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={score === s}
                onClick={() => setScore(s)}
                className={`rounded-xl px-3 py-2.5 text-left ring-1 transition ${
                  score === s ? `${SCORE_STYLE[s]} ring-2 shadow-sm` : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                <span className="block text-sm font-semibold">{t(`peerReview.score.${s}`)}</span>
                <span className="mt-0.5 block text-xs opacity-80">{t(`peerReview.scoreHelp.${s}`)}</span>
              </button>
            ))}
          </div>
          <label className="block text-xs font-medium text-slate-600">
            {needsComment ? t('peerReview.commentRequired') : t('peerReview.commentOptional')}
            <textarea
              maxLength={1000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="mt-1 block min-h-[72px] w-full rounded-lg border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
            />
          </label>
          <p className="text-xs text-slate-500">{t('peerReview.noChangeNote')}</p>
          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={!ready || busy}
              icon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              onClick={() =>
                score && void run(() => submitPeerReview(caseKey, score, comment), 'peerReview.saved', 'peerReview.saveFailed')
              }
            >
              {t('peerReview.submit')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
