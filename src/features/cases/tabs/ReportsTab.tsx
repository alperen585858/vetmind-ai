import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import { FileText } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { useApp } from '../../../shared/shell/AppContext'
import { Card } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { EmptyState } from '../../../shared/ui/EmptyState'
import { StatusBadge } from '../../../shared/ui/StatusBadge'
import { CitedText } from '../../../shared/ui/CitedText'
import { GroundingWarnings } from '../../../shared/ui/GroundingWarnings'
import { useWarningVerdict } from '../../../shared/hooks/useWarningVerdict'
import { useMinorChecks } from '../../../shared/hooks/useMinorChecks'
import type { VetCase } from '../../../shared/types'
import { usePageParts } from '../../../shared/shell/PageParts'

export function ReportWorkspace({ c }: { c: VetCase }) {
  const { ComparisonSection } = usePageParts()
  const { t } = useLocale()
  const { role } = useApp()
  const nav = useLocalizedNavigate()
  const draft = c.backendDraft
  const onVerdict = useWarningVerdict(c)
  const minorChecks = useMinorChecks()

  if (!draft && !c.aiDraft && !c.report) {
    // The referring side gets the approved report only (server rule); until then it waits.
    const awaiting = (role === 'vet' || role === 'clinic_owner') && c.status !== 'taslak'
    return (
      <Card>
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title={t(awaiting ? 'cases.detail.awaitingSpecialist' : 'cases.detail.noReportYet')}
          text={t(awaiting ? 'cases.detail.awaitingSpecialistBody' : 'cases.detail.noReportYetBody')}
        />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {draft?.comparison && (c.backendCaseId || c.id.startsWith('case-')) && (
        <ComparisonSection caseId={c.backendCaseId || c.id} comparison={draft.comparison} editable={false} />
      )}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-navy-900">{t('cases.detail.reportStatus')}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-600">
              <StatusBadge status={c.status} />
              {draft?.version ? t('finishedCase.version', { n: draft.version }) : null}
            </div>
            {draft?.generation?.model_id ? (
              <p className="mt-1 text-xs text-slate-500">{t('finishedCase.draftedBy', { model: draft.generation.model_id })}</p>
            ) : null}
            {draft?.synthetic !== false && (
              <p className="mt-2 text-xs font-semibold text-amber-800">{t('cases.detail.aiDraftNotCertified')}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {c.status === 'onaylandi' && (
              <Button size="sm" onClick={() => nav(`/raporlar/${c.id}`)}>
                {t('finishedCase.printPdf')}
              </Button>
            )}
            {/* The radiologist workspace is expert-only; vets would just be bounced. */}
            {role === 'expert' && c.status === 'uzman_incelemesinde' && (
              <Button size="sm" variant="secondary" onClick={() => nav(`/vakalar/${c.id}/calisma`)}>
                {t('cases.detail.workspace')}
              </Button>
            )}
          </div>
        </div>
      </Card>
      <GroundingWarnings
        warnings={draft?.validation_warnings}
        checked={Boolean(draft?.generation.prompt_version)}
        verdicts={draft?.warning_verdicts}
        onVerdict={onVerdict}
        minorChecks={minorChecks}
      />
      {(draft || c.report || c.aiDraft) && (
        <Card className="p-5">
          <dl className="space-y-4 text-sm">
            {[
              [t('cases.detail.secTechnique'), draft?.technique?.text ?? c.report?.klinikOzet ?? c.aiDraft?.klinikOzet],
              [t('cases.detail.secFindings'), draft?.findings?.text ?? c.report?.bulgular ?? c.aiDraft?.bulgular],
              [t('cases.detail.secImpression'), draft?.impression?.text ?? c.report?.degerlendirme ?? c.aiDraft?.degerlendirme],
              [t('cases.detail.secRecommendations'), draft?.recommendations?.text ?? c.report?.oneriler ?? c.aiDraft?.oneriler],
            ].map(([label, text]) =>
              text ? (
                <div key={String(label)}>
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-teal-700">{label}</dt>
                  <dd className="mt-1">
                    <CitedText
                      text={String(text)}
                      citationMap={draft?.citation_map}
                      sources={draft?.rag_citations}
                      findings={c.backendFindings?.findings}
                      className="text-navy-900"
                    />
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        </Card>
      )}
    </div>
  )
}
