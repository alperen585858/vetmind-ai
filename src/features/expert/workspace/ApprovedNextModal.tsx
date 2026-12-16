import { ArrowRight, CheckCircle2, FileText } from 'lucide-react'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { modalityLabel, regionLabel } from '../../../shared/lib/displayClean'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { BackendCaseSummary } from '../../../shared/types'
import { Button } from '../../../shared/ui/Button'
import { Modal } from '../../../shared/ui/Modal'
import { PriorityBadge } from '../../../shared/ui/StatusBadge'
import { waitLabel } from '../ExpertWorklistTable'

/** After an approval: the next waiting case is one click away, and so is the approved report. */
export function ApprovedNextModal({
  next,
  waiting,
  onNext,
  onReport,
}: {
  next: BackendCaseSummary | null
  waiting: number
  onNext: () => void
  onReport: () => void
}) {
  const { t } = useLocale()
  const c = next ? summaryToVetCase(next) : null
  return (
    <Modal
      open={next !== null}
      onClose={onReport}
      title={t('review.workspace.approvedNext.title')}
      footer={
        <>
          <Button variant="secondary" size="sm" icon={<FileText className="h-3.5 w-3.5" aria-hidden />} onClick={onReport}>
            {t('review.workspace.approvedNext.report')}
          </Button>
          <Button size="sm" data-autofocus icon={<ArrowRight className="h-3.5 w-3.5" aria-hidden />} onClick={onNext}>
            {t('review.workspace.approvedNext.next')}
          </Button>
        </>
      }
    >
      {c && next ? (
        <div className="space-y-3 text-sm text-slate-600">
          <p className="flex items-center gap-2 text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
            {t('review.workspace.approvedNext.waiting', { n: waiting })}
          </p>
          <div className="rounded-xl bg-slate-50 px-4 py-3">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-navy-900">
              {c.patient.name}
              {c.priority !== 'Normal' ? <PriorityBadge priority={c.priority} /> : null}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {modalityLabel(t, next.modality)} · {regionLabel(t, next.anatomical_region)} · {waitLabel(c, t)}
            </p>
          </div>
        </div>
      ) : null}
    </Modal>
  )
}
