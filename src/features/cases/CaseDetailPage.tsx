import { useEffect, useMemo, useState } from 'react'
import { ageWeightLabel, moduleLabel, sexLabel, speciesLabel } from '../../shared/lib/patientLabels'
import { useParams, useSearchParams } from 'react-router-dom'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import {
  ArrowLeft,
  AlertCircle,
  ChevronDown,
  FileSearch,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Microscope,
  Paperclip,
  Sparkles,
  Stethoscope,
  XCircle,
} from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Card } from '../../shared/ui/Card'
import { Button } from '../../shared/ui/Button'
import { PriorityBadge, StatusBadge } from '../../shared/ui/StatusBadge'
import { EmptyState } from '../../shared/ui/EmptyState'
import { CaseStatusCard } from './CaseStatusCard'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { fmtDate } from '../../shared/lib/format'
import { PollingCancelledError, requestCancelAnalysisJob, resendCaseToAI } from '../../shared/api'

import { Overview } from './tabs/ClinicalTab'
import { CaseCancelActions } from './CaseCancelActions'
import { Imaging } from './tabs/DicomTab'
import { AssessmentView } from './tabs/FindingsTab'
import { SourcesView } from './tabs/RagTab'
import { ReportWorkspace } from './tabs/ReportsTab'
import { Documents } from './tabs/DocumentsTab'
import { CaseHistoryPanel } from './tabs/HistoryTab'
import { CaseMessages } from './CaseMessages'
import { CaseOutcomeCard } from './CaseOutcomeCard'
import { CaseResult } from './CaseResult'
import { OwnerSummaryCard } from './OwnerSummaryCard'
import { manualReviewText } from '../../shared/lib/manualReviewText'
import { usePageParts } from '../../shared/shell/PageParts'
export { AssessmentView }

// #73: one tab row; each tab has its own ?tab= address.
const TAB_DEFS = [
  { key: 'genel', labelKey: 'cases.detail.tabOverview', icon: <Stethoscope className="h-4 w-4" /> },
  { key: 'goruntu', labelKey: 'cases.detail.tabImaging', icon: <ImageIcon className="h-4 w-4" /> },
  { key: 'rapor', labelKey: 'cases.detail.tabReport', icon: <FileText className="h-4 w-4" /> },
  { key: 'belgeler', labelKey: 'cases.detail.tabDocuments', icon: <Paperclip className="h-4 w-4" /> },
] as const

export type CaseDetailTab = (typeof TAB_DEFS)[number]['key']

// Old addresses still work: AI findings and sources now live in Report, history in Documents.
const TAB_ALIASES: Record<string, CaseDetailTab> = {
  imaging: 'goruntu',
  ai: 'rapor',
  bulgular: 'rapor',
  sources: 'rapor',
  kaynaklar: 'rapor',
  gecmis: 'belgeler',
}

/** Known tabs and their aliases; anything else (e.g. the removed ?tab=mesajlar) opens the overview. */
export function normalizeCaseDetailTab(value: string | null): CaseDetailTab {
  if (!value) return 'genel'
  if (TAB_DEFS.some((d) => d.key === value)) return value as CaseDetailTab
  return TAB_ALIASES[value] ?? 'genel'
}

function DetailSkeleton({ loadingLabel }: { loadingLabel: string }) {
  return (
    <div className="animate-pulse space-y-4" aria-busy="true" aria-label={loadingLabel}>
      <div className="h-10 w-2/3 rounded-lg bg-slate-100" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-48 rounded-xl bg-slate-100" />
        <div className="h-48 rounded-xl bg-slate-100" />
      </div>
      <div className="h-40 rounded-xl bg-slate-100" />
    </div>
  )
}

export default function CaseDetail() {
  const { CaseCareBanners, PeerReviewPanel, PriorStudiesPanel } = usePageParts()
  const { id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { getCase, role, hydrateBackendCase, pushToast } = useApp()
  const { t, locale } = useLocale()
  const canControlAnalysis = role === 'vet' || role === 'expert'
  const tabs = useMemo(
    () => TAB_DEFS.map((tab) => ({ ...tab, label: t(tab.labelKey) })),
    [t],
  )
  const nav = useLocalizedNavigate()
  const c = getCase(id)
  const [loading, setLoading] = useState(() => Boolean(id.startsWith('case-') && !c))
  const [loadError, setLoadError] = useState<string | null>(null)
  const [stoppingAnalysis, setStoppingAnalysis] = useState(false)
  const [resendingAi, setResendingAi] = useState(false)
  const routeTab = params.get('tab')
  const tab = normalizeCaseDetailTab(routeTab)

  useEffect(() => {
    // Old or unknown tab addresses (?tab=gecmis, ?tab=mesajlar) are rewritten to the tab they open.
    const canonical = normalizeCaseDetailTab(routeTab)
    if (routeTab && canonical !== routeTab) {
      const nextParams = new URLSearchParams(params)
      nextParams.set('tab', canonical)
      setParams(nextParams, { replace: true })
    }
  }, [routeTab, params, setParams])

  // A new history entry per tab, so the browser back button returns to the previous tab.
  const selectTab = (nextTab: CaseDetailTab) => {
    if (nextTab === tab) return
    const nextParams = new URLSearchParams(params)
    nextParams.set('tab', nextTab)
    setParams(nextParams)
  }

  const reload = () => {
    if (!id.startsWith('case-')) return
    setLoading(true)
    setLoadError(null)
    void hydrateBackendCase(id).then((mapped) => {
      if (!mapped) {
        setLoadError(t('cases.detail.loadFailedHint'))
      }
      setLoading(false)
    })
  }

  useEffect(() => {
    if (!id.startsWith('case-')) {
      setLoading(false)
      setLoadError(null)
      return
    }
    // A list/worklist summary also has modality but no findings: only skip the fetch when the
    // detail data is already here (otherwise the AI tab stayed on "AI çalışıyor…" forever).
    // A full record loaded at the current status counts too (#116): drafts used to be skipped
    // outright to avoid refetching a record without AI output, so their history never loaded.
    // A status change (e.g. analysis finished) still fetches again.
    if (c?.fromBackend && (c.ai || c.backendFindings || c.detailLoadedStatus === c.status)) {
      setLoading(false)
      setLoadError(null)
      return
    }
    setLoading(true)
    setLoadError(null)
    let cancelled = false
    void hydrateBackendCase(id).then((mapped) => {
      if (cancelled) return
      if (!mapped && !getCase(id)) {
        setLoadError(t('cases.detail.loadFailed'))
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [id, c?.fromBackend, c?.ai, c?.backendFindings, c?.status, c?.modality, hydrateBackendCase, getCase])

  if (!c && loading) {
    return (
      <Card className="p-6">
        <DetailSkeleton loadingLabel={t('cases.detail.loadingAria')} />
      </Card>
    )
  }

  if (!c) {
    return (
      <Card>
        <EmptyState
          icon={<FileSearch className="h-6 w-6" />}
          title={t('cases.detail.notFound')}
          text={loadError ?? t('cases.detail.notFoundHint')}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {id.startsWith('case-') && (
                <Button size="sm" variant="secondary" onClick={reload}>
                  {t('common.retry')}
                </Button>
              )}
              <LocalizedLink className="text-sm font-medium text-teal-700" to="/vakalar">
                {t('cases.detail.backToCases')}
              </LocalizedLink>
            </div>
          }
        />
      </Card>
    )
  }

  /** Re-run the AI pipeline (radiologist: any finished case; vet: a failed analysis). */
  const resendToAi = () => {
    const caseKey = c.backendCaseId || c.id
    if (!caseKey.startsWith('case-') || resendingAi) return
    const openRevisionFirst = c.status === 'onaylandi'
    setResendingAi(true)
    void resendCaseToAI(caseKey, { openRevisionFirst, cancelBackendOnAbort: true })
      .then(async (result) => {
        await hydrateBackendCase(caseKey)
        pushToast({
          tone: result.outcome === 'failed' ? 'error' : 'success',
          title:
            result.outcome === 'failed'
              ? t('cases.detail.toastResendFailed')
              : t('cases.detail.toastResendOk'),
          body:
            result.outcome === 'failed'
              ? result.job.error_message || undefined
              : openRevisionFirst
                ? t('cases.detail.toastResendBodyRevision')
                : t('cases.detail.toastResendBodyDraft'),
        })
        nav(`/vakalar/${c.id}/isleme`)
      })
      .catch((err) => {
        if (err instanceof PollingCancelledError) {
          pushToast({ tone: 'info', title: t('cases.detail.toastAnalysisStopped') })
          return
        }
        pushToast({
          tone: 'error',
          title: t('cases.detail.toastResendSendFailed'),
          body: toastErrorBody(err, t),
        })
      })
      .finally(() => setResendingAi(false))
  }

  // A finished case opens with its result; everything before that opens with where it stands.
  const finished = c.status === 'onaylandi'
  const priorStudies =
    c.backendCaseId || c.id.startsWith('case-') ? (
      <PriorStudiesPanel
        caseId={c.backendCaseId || c.id}
        canLink={role === 'vet' || role === 'admin'}
        onLinked={() => void hydrateBackendCase(c.id)}
      />
    ) : null
  const goTo = (anchor: string) => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  return (
    <>
      <section
        className="mb-4 rounded-2xl border border-slate-200/90 bg-white px-5 py-4"
        aria-label={t('cases.detail.patientBannerAria')}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <LocalizedLink
            to={role === 'expert' ? '/kuyruk' : '/vakalar'}
            aria-label={role === 'expert' ? t('cases.detail.backToQueue') : t('cases.detail.backToCases')}
            title={role === 'expert' ? t('cases.detail.backToQueue') : t('cases.detail.backToCases')}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden />
          </LocalizedLink>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl font-bold tracking-tight text-navy-900">{c.patient.name}</h1>
              <StatusBadge status={c.status} />
              {c.priority !== 'Normal' ? <PriorityBadge priority={c.priority} /> : null}
            </div>
            <p className="mt-0.5 text-sm text-slate-500">
              {[speciesLabel(c.patient.species, t), c.patient.breed, c.patient.age || c.patient.weight ? ageWeightLabel(c.patient.age, c.patient.weight, t) : '', sexLabel(c.patient.sex, t), moduleLabel(c.module, t), fmtDate(c.createdAt, locale)].filter((part) => part && part !== '—').join(' · ')}
              <span className="ml-2 font-mono text-xs text-slate-400">{c.no}</span>
              {c.patientId && role !== 'admin' ? (
                <LocalizedLink
                  to={`/hastalar/${encodeURIComponent(c.patientId)}`}
                  className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline"
                >
                  <History className="h-3.5 w-3.5" aria-hidden />
                  {t('cases.detail.patientHistory')}
                </LocalizedLink>
              ) : null}
            </p>
          </div>
        <div className="flex flex-wrap gap-2 empty:hidden">
          {canControlAnalysis && (c.status === 'isleniyor' || c.status === 'ai_analizi') && (
            <>
              <Button variant="secondary" icon={<Loader2 className="h-4 w-4 animate-spin" />} onClick={() => nav(`/vakalar/${c.id}/isleme`)}>
                {t('cases.detail.watchPipeline')}
              </Button>
              {(c.backendJobId || c.backendCaseId) && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={stoppingAnalysis}
                  icon={
                    stoppingAnalysis ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <XCircle className="h-4 w-4" />
                    )
                  }
                  onClick={() => {
                    const jobId = c.backendJobId
                    if (!jobId || stoppingAnalysis) {
                      nav(`/vakalar/${c.id}/isleme`)
                      return
                    }
                    setStoppingAnalysis(true)
                    void requestCancelAnalysisJob(jobId)
                      .then(async () => {
                        pushToast({
                          tone: 'info',
                          title: t('cases.detail.toastStoppingAnalysis'),
                          body: t('cases.detail.toastCancelSent'),
                        })
                        if (c.backendCaseId) await hydrateBackendCase(c.backendCaseId)
                        nav(`/vakalar/${c.id}/isleme`)
                      })
                      .catch((err) => {
                        pushToast({
                          tone: 'error',
                          title: t('cases.detail.toastStopFailed'),
                          body: toastErrorBody(err, t),
                        })
                      })
                      .finally(() => setStoppingAnalysis(false))
                  }}
                >
                  {stoppingAnalysis ? t('cases.detail.stopping') : t('cases.detail.stopAnalysis')}
                </Button>
              )}
            </>
          )}
          {role === 'expert' &&
            (c.status === 'uzman_incelemesinde' ||
              c.status === 'revizyon' ||
              c.status === 'manuel_inceleme' ||
              c.status === 'analiz_basarisiz') && (
            <Button icon={<Microscope className="h-4 w-4" />} onClick={() => nav(`/vakalar/${c.id}/calisma`)}>
              {c.status === 'manuel_inceleme' || c.status === 'analiz_basarisiz'
                ? t('cases.detail.manualWorkspace')
                : t('cases.detail.workspace')}
            </Button>
          )}
          {finished && (
            <Button className="hidden sm:inline-flex" variant="success" icon={<FileText className="h-4 w-4" />} onClick={() => nav(`/raporlar/${c.id}`)}>
              {t('cases.detail.viewApprovedReport')}
            </Button>
          )}
          <CaseCancelActions c={c} />
          {role === 'expert' && c.status === 'onaylandi' && (
            <Button
              variant="secondary"
              icon={<Microscope className="h-4 w-4" />}
              onClick={() => nav(`/vakalar/${c.id}/calisma`)}
            >
              {t('cases.detail.reviseWorkspace')}
            </Button>
          )}
          {role === 'expert' &&
            Boolean(c.backendCaseId || c.id.startsWith('case-')) &&
            !['isleniyor', 'ai_analizi', 'taslak'].includes(c.status) && (
              <Button
                variant="secondary"
                size="sm"
                disabled={resendingAi}
                icon={
                  resendingAi ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )
                }
                onClick={resendToAi}
              >
                {resendingAi
                  ? t('cases.detail.aiRunning')
                  : c.status === 'onaylandi'
                    ? t('cases.detail.reviseAndResendAi')
                    : t('cases.detail.resendAi')}
              </Button>
            )}
        </div>
        </div>
      </section>

      <div className="mb-5 empty:hidden">
        <CaseCareBanners c={c} onChanged={() => void hydrateBackendCase(c.id)} />
      </div>

      {finished ? null : (
        <div className="mb-5">
          <CaseStatusCard c={c} onAsk={role === 'vet' && tab === 'genel' ? () => goTo('case-ask') : undefined} />
        </div>
      )}

      {c.status === 'revizyon' && c.statusNote && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p><strong>{t('cases.detail.revisionRequest')}</strong> {c.statusNote}</p>
        </div>
      )}
      {c.status === 'analiz_basarisiz' && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p>
              <strong>{t('cases.detail.analysisFailedTitle')}</strong>{' '}
              {c.statusNote?.trim() || t('cases.detail.analysisFailedDefault')}
            </p>
            {role === 'expert' && (
              <Button className="mt-2" size="sm" onClick={() => nav(`/vakalar/${c.id}/calisma`)}>
                {t('cases.detail.startManualDraft')}
              </Button>
            )}
            {role === 'vet' && Boolean(c.backendCaseId || c.id.startsWith('case-')) && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={resendingAi}
                  icon={resendingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  onClick={resendToAi}
                >
                  {t('cases.detail.retryAnalysis')}
                </Button>
                <span className="text-xs text-rose-800/80">{t('cases.detail.retryAnalysisHint')}</span>
              </div>
            )}
          </div>
        </div>
      )}
      {c.status === 'iptal' && (
        <div className="mb-5 rounded-xl border border-slate-300 bg-slate-50 p-4 text-sm text-slate-700" role="status">
          <strong>{t('cases.cancel.bannerTitle')}</strong>{' '}
          {c.cancelReason ? `${t('cases.cancel.reason')}: ${c.cancelReason}` : ''}
          {c.cancelledBy ? ` · ${c.cancelledBy}` : ''}
          {c.cancelledAt ? ` · ${fmtDate(c.cancelledAt, locale)}` : ''}
        </div>
      )}
      {c.status === 'manuel_inceleme' && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-slate-300 bg-slate-50 p-4 text-sm text-slate-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p>
              <strong>{t('cases.detail.manualReviewTitle')}</strong>{' '}
              {c.statusNote?.trim() || manualReviewText(c.notAnalyzedReasons, t)}
            </p>
            {role === 'expert' && (
              <Button className="mt-2" size="sm" onClick={() => nav(`/vakalar/${c.id}/calisma`)}>
                {t('cases.detail.manualWorkspace')}
              </Button>
            )}
          </div>
        </div>
      )}
      {c.status === 'reddedildi' && c.statusNote && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <p><strong>{t('cases.detail.rejectReason')}</strong> {c.statusNote}</p>
        </div>
      )}

      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist" aria-label={t('cases.detail.tabsAria')}>
        {tabs.map((tabItem) => (
          <button
            key={tabItem.key}
            id={`case-tab-${tabItem.key}`}
            type="button"
            role="tab"
            aria-selected={tab === tabItem.key}
            aria-controls={`case-panel-${tabItem.key}`}
            onClick={() => selectTab(tabItem.key)}
            className={`-mb-px flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition ${
              tab === tabItem.key ? 'border-b-2 border-vet-turquoise text-vet-turquoise' : 'border-transparent text-slate-500 hover:text-navy-800'
            }`}
          >
            {tabItem.icon} {tabItem.label}
          </button>
        ))}
      </div>

      <div
        id={`case-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`case-tab-${tab}`}
        className="space-y-5"
      >
        {tab === 'genel' && (
          <>
            {finished ? (
              <CaseResult
                c={c}
                image={<Imaging c={c} onOpenTools={() => selectTab('goruntu')} />}
                messages={<div id="case-ask" className="scroll-mt-24"><CaseMessages c={c} /></div>}
                prior={priorStudies}
              />
            ) : null}
            <div className="empty:hidden">
              <CaseOutcomeCard c={c} onChanged={() => void hydrateBackendCase(c.id)} />
            </div>
            <div className="empty:hidden">
              <PeerReviewPanel c={c} onChanged={() => void hydrateBackendCase(c.id)} />
            </div>
            {(c.backendCaseId || c.id.startsWith('case-')) && c.status === 'onaylandi' && (
              // Issue #113: plain-language note for the owner (vet writes, radiologist reads).
              <div id="owner-summary" className="scroll-mt-24">
                <OwnerSummaryCard caseId={c.backendCaseId || c.id} canWrite={role === 'vet' || role === 'admin'} />
              </div>
            )}
            {finished ? (
              <details className="group rounded-2xl border border-slate-200/90 bg-white px-5 py-3" data-testid="case-intake">
                <summary className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-sm font-semibold text-navy-900">
                  {t('finishedCase.intake')}
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition group-open:rotate-180" aria-hidden />
                </summary>
                <div className="mt-3">
                  <Overview c={c} withMessages={false} />
                </div>
              </details>
            ) : (
              <Overview c={c} />
            )}
            {finished ? null : priorStudies}
          </>
        )}
        {tab === 'goruntu' && <Imaging c={c} />}
        {tab === 'rapor' && (
          <>
            <ReportWorkspace c={c} />
            <AssessmentView c={c} />
            <SourcesView c={c} />
          </>
        )}
        {tab === 'belgeler' && (
          <>
            <Documents c={c} />
            <CaseHistoryPanel c={c} />
          </>
        )}
      </div>

      {finished && tab === 'genel' ? (
        <div className="no-print sticky bottom-0 z-10 -mx-4 -mb-6 mt-5 flex gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:hidden">
          <Button className="flex-1" onClick={() => (role === 'vet' ? goTo('owner-summary') : nav(`/raporlar/${c.id}`))}>
            {t(role === 'vet' ? 'ownerSummary.title' : 'finishedCase.fullReport')}
          </Button>
          {role === 'admin' ? null : (
            <Button variant="secondary" onClick={() => goTo('case-ask')}>
              {t(role === 'expert' ? 'finishedCase.writeVet' : 'finishedCase.ask')}
            </Button>
          )}
        </div>
      ) : null}
    </>
  )
}
