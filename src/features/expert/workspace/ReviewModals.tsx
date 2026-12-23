import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, EyeOff, Loader2, Sparkles } from 'lucide-react'
import { ApprovalCareFields, approvalCareReady, type ApprovalCare } from './ApprovalCare'
import { needsAcknowledgement, type ApprovalChecks } from './approvalChecks'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { Modal } from '../../../shared/ui/Modal'

export type ReviewModal = null | 'approve' | 'revizyon' | 'reddedildi' | 'sil'

/** Reason text and codes are required (≥10 chars, ≥1 code) for revision / reject. */
export function reasonIsValid(reason: string, reasonCodes: string[]): boolean {
  return reason.trim().length >= 10 && reasonCodes.length >= 1
}

export function DeleteCaseModal({
  open,
  deleting,
  patientName,
  caseNo,
  caseKey,
  onClose,
  onConfirm,
}: {
  open: boolean
  deleting: boolean
  patientName: string
  caseNo: string
  caseKey: string
  onClose: () => void
  onConfirm: () => void
}) {
  const { t } = useLocale()
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!deleting) onClose()
      }}
      title={t('review.workspace.deleteConfirmTitle')}
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={deleting} onClick={onClose}>
            {t('review.workspace.giveUp')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={deleting || !caseKey.startsWith('case-')}
            icon={deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <EyeOff className="h-3.5 w-3.5" />}
            onClick={onConfirm}
          >
            {deleting ? t('review.workspace.deleting') : t('review.workspace.yesDelete')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-slate-600">
        <p>
          <strong className="text-navy-900">{patientName}</strong> {t('review.workspace.deleteConfirmBody')}
        </p>
        <p className="rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-500">
          {caseNo} · {caseKey}
        </p>
        <p className="text-xs text-rose-700">{t('review.workspace.deleteIrreversible')}</p>
      </div>
    </Modal>
  )
}

export function DecisionModal({
  modal,
  immutable,
  isBackendCase,
  reportableEvidenceCount,
  checkWarning = null,
  finalLook = null,
  reason,
  setReason,
  reasonCodes,
  setReasonCodes,
  rememberLesson,
  setRememberLesson,
  regenerating,
  onClose,
  onRegenerate,
  onDecide,
  care,
  setCare,
  recheck = null,
  approvalChecks,
  notesPending = false,
  seriousAck,
  conflictAck,
}: {
  modal: ReviewModal
  immutable: boolean
  isBackendCase: boolean
  reportableEvidenceCount: number
  /** Plain warning when the sentence check questioned sentences still in the report. */
  checkWarning?: string | null
  /** Slips in the text itself, shown in the approve modal. */
  finalLook?: ReactNode
  reason: string
  setReason: (v: string) => void
  reasonCodes: string[]
  setReasonCodes: (update: (prev: string[]) => string[]) => void
  rememberLesson: boolean
  setRememberLesson: (v: boolean) => void
  regenerating: boolean
  onClose: () => void
  onRegenerate: () => void
  onDecide: (action: 'approve' | 'reject' | 'request_revision') => void
  /** Critical result / follow-up chosen with the approval (approve modal only). */
  care?: ApprovalCare
  setCare?: (next: ApprovalCare) => void
  /** An interval for a repeat study that the report names. */
  recheck?: { weeks: number; sentence: string } | null
  /** Unedited AI text / no image shown: the specialist must tick that they saw it. */
  approvalChecks?: ApprovalChecks
  /** Final-look notes still loading or not all ticked: approval waits (the server checks again). */
  notesPending?: boolean
  /** Serious check warnings still open: approved only with this box ticked. */
  seriousAck?: { count: number; checked: boolean; onChange: (on: boolean) => void }
  /** Undecided conflicts between models: decide them in the Models tab, or approve knowingly. */
  conflictAck?: { count: number; checked: boolean; onChange: (on: boolean) => void; onOpenModels: () => void }
}) {
  const { t } = useLocale()
  const mustAcknowledge = modal === 'approve' && Boolean(approvalChecks && needsAcknowledgement(approvalChecks))
  const [acknowledged, setAcknowledged] = useState(false)
  useEffect(() => setAcknowledged(false), [modal])
  const reasonCodeOptions = useMemo(
    () => [
      { id: 'wrong_finding', label: t('review.workspace.wrongFinding') },
      { id: 'missing_finding', label: t('review.workspace.missingFinding') },
      { id: 'report_quality', label: t('review.workspace.reportQuality') },
    ],
    [t],
  )
  const revising = modal === 'revizyon' && isBackendCase
  const reasonOk = reasonIsValid(reason, reasonCodes)

  return (
    <Modal
      open={modal !== null && modal !== 'sil'}
      onClose={onClose}
      title={
        modal === 'approve'
          ? t('review.workspace.modalApproveTitle')
          : modal === 'revizyon'
            ? immutable
              ? t('review.workspace.modalReviseApproved')
              : t('review.workspace.modalRevision')
            : t('review.workspace.modalReject')
      }
    >
      {modal === 'approve' ? (
        <div className="space-y-3 text-sm text-slate-600">
          <p>{t('review.workspace.approveBody')}</p>
          {checkWarning ? (
            <p className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden />
              {checkWarning}
            </p>
          ) : null}
          {seriousAck && seriousAck.count > 0 ? (
            <label className="flex items-start gap-2 rounded-lg border border-rose-200 bg-white px-3 py-2 font-medium text-rose-950">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-rose-300 accent-teal-600"
                checked={seriousAck.checked}
                onChange={(e) => seriousAck.onChange(e.target.checked)}
              />
              {t('readingRoom.approveAckSerious', { n: seriousAck.count })}
            </label>
          ) : null}
          {conflictAck && conflictAck.count > 0 ? (
            <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-950" data-approve-conflicts={conflictAck.count}>
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden />
                <span>
                  {t('readingRoom.approveConflicts', { n: conflictAck.count })}{' '}
                  <button type="button" className="font-semibold underline" onClick={conflictAck.onOpenModels}>
                    {t('readingRoom.approveConflictsOpen')}
                  </button>
                </span>
              </p>
              <label className="flex items-start gap-2 font-medium">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-rose-300 accent-teal-600"
                  checked={conflictAck.checked}
                  onChange={(e) => conflictAck.onChange(e.target.checked)}
                />
                {t('readingRoom.approveConflictsAck')}
              </label>
            </div>
          ) : null}
          {finalLook}
          {mustAcknowledge && approvalChecks ? (
            <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950" role="alert">
              {approvalChecks.aiUnchanged ? (
                <p className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                  {t('review.workspace.approveAiUnchanged')}
                </p>
              ) : null}
              {approvalChecks.noImageViewed ? (
                <p className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                  {t('review.workspace.approveNoImageViewed')}
                </p>
              ) : null}
              <label className="flex items-start gap-2 font-medium">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 accent-teal-600"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                />
                {t('review.workspace.approveAcknowledge')}
              </label>
            </div>
          ) : null}
          {reportableEvidenceCount === 0 ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
              {t('review.workspace.approveNoEvidence')}
            </p>
          ) : (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-950">
              {t('review.workspace.approveEvidenceCount', { count: reportableEvidenceCount })}
            </p>
          )}
          {care && setCare ? <ApprovalCareFields care={care} onChange={setCare} recheck={recheck} /> : null}
        </div>
      ) : (
        <>
          {modal === 'revizyon' && immutable && (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
              {t('review.workspace.reviseImmutableNote')}
            </p>
          )}
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            {t('review.workspace.reasonCodes')}
          </p>
          <div className="mb-3 flex flex-wrap gap-2">
            {reasonCodeOptions.map((opt) => {
              const on = reasonCodes.includes(opt.id)
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setReasonCodes((prev) => (on ? prev.filter((x) => x !== opt.id) : [...prev, opt.id]))}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${
                    on ? 'bg-teal-50 text-teal-900 ring-teal-300' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <label className="block">
            <span className="label">{t('review.workspace.reasonRequired')}</span>
            <textarea
              className="input min-h-[100px]"
              placeholder={t('review.workspace.reasonPlaceholder')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p className="mt-2 text-xs text-slate-500">{t('review.workspace.reasonHint')}</p>
          {revising && (
            <label className="mt-3 flex items-start gap-2 text-sm text-navy-900">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-teal-600"
                checked={rememberLesson}
                onChange={(e) => setRememberLesson(e.target.checked)}
              />
              <span>
                {t('review.workspace.rememberLesson')}
                <span className="mt-0.5 block text-xs text-slate-500">{t('review.workspace.rememberLessonHint')}</span>
              </span>
            </label>
          )}
        </>
      )}
      {revising && (
        <p className="mt-3 rounded-lg bg-violet-50 px-3 py-2 text-xs text-violet-900">
          {t('review.workspace.regenerateAiHint')}
        </p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onClose} disabled={regenerating}>
          {t('common.cancel')}
        </Button>
        {revising && (
          <Button
            size="sm"
            variant="secondary"
            icon={regenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            disabled={regenerating || !reasonOk}
            onClick={onRegenerate}
          >
            {regenerating ? t('review.workspace.regenerating') : t('review.workspace.regenerateWithAi')}
          </Button>
        )}
        <Button
          size="sm"
          variant={modal === 'reddedildi' ? 'danger' : 'primary'}
          disabled={
            regenerating ||
            (modal === 'approve'
              ? Boolean(care && !approvalCareReady(care)) ||
                (mustAcknowledge && !acknowledged) ||
                Boolean(notesPending) ||
                Boolean(seriousAck && seriousAck.count > 0 && !seriousAck.checked) ||
                Boolean(conflictAck && conflictAck.count > 0 && !conflictAck.checked)
              : modal !== null && !reasonOk)
          }
          onClick={() => onDecide(modal === 'approve' ? 'approve' : modal === 'revizyon' ? 'request_revision' : 'reject')}
        >
          {modal === 'approve'
            ? t('review.workspace.confirmApprove')
            : modal === 'revizyon'
              ? t('review.workspace.saveRevisionManual')
              : t('review.workspace.confirmReject')}
        </Button>
      </div>
    </Modal>
  )
}
