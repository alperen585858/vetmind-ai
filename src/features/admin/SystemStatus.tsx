import { useEffect, useState } from 'react'
import { CheckCircle2, Cpu, Gauge, Rocket, Timer, Zap, AlertTriangle, ListOrdered, Server, RefreshCw } from 'lucide-react'
import { Card, CardHeader, StatCard } from '../../shared/ui/Card'
import { PageHeader } from '../../shared/ui/PageHeader'
import { Button } from '../../shared/ui/Button'
import { Modal } from '../../shared/ui/Modal'
import { ModelReadinessCard } from './ModelReadinessCard'
import { SERVICES } from './demoInfra'
import { useLocale } from '../../shared/shell/LocaleContext'
import {
  BackendUnavailableError,
  applyRetentionPlan,
  fetchBackendHealth,
  fetchModelReadiness,
  fetchRetentionPlan,
  type BackendHealth,
  type BackendModelReadiness,
  type RetentionPlanResponse,
} from '../../shared/api'
export default function SystemStatus() {
  const { t } = useLocale()
  const [health, setHealth] = useState<BackendHealth | null>(null)
  const [healthError, setHealthError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [readiness, setReadiness] = useState<BackendModelReadiness | null>(null)
  const [readinessError, setReadinessError] = useState<string | null>(null)
  const [retentionPlan, setRetentionPlan] = useState<RetentionPlanResponse | null>(null)
  const [retentionError, setRetentionError] = useState<string | null>(null)
  const [retentionLoading, setRetentionLoading] = useState(false)
  const [applyOpen, setApplyOpen] = useState(false)
  const [applying, setApplying] = useState(false)

  const loadHealth = () => {
    setLoading(true)
    setHealthError(null)
    setReadinessError(null)
    void Promise.all([
      fetchBackendHealth()
        .then((h) => {
          setHealth(h)
          setHealthError(null)
        })
        .catch((err) => {
          setHealth(null)
          setHealthError(
            err instanceof BackendUnavailableError
              ? t('auth.backendUnreachable')
              : err instanceof Error
                ? err.message
                : t('admin.healthFetchFail'),
          )
        }),
      fetchModelReadiness()
        .then((r) => {
          setReadiness(r)
          setReadinessError(null)
        })
        .catch((err) => {
          setReadiness(null)
          setReadinessError(
            err instanceof BackendUnavailableError
              ? t('auth.backendUnreachable')
              : err instanceof Error
                ? err.message
                : t('admin.readinessFetchFail'),
          )
        }),
    ]).finally(() => setLoading(false))
  }

  useEffect(() => {
    loadHealth()
  }, [])

  const loadRetentionDryRun = () => {
    setRetentionLoading(true)
    setRetentionError(null)
    void fetchRetentionPlan()
      .then((plan) => {
        setRetentionPlan(plan)
        setRetentionError(null)
      })
      .catch((err) => {
        setRetentionPlan(null)
        setRetentionError(
          err instanceof BackendUnavailableError
            ? t('auth.backendUnreachable')
            : err instanceof Error
              ? err.message
              : t('admin.retentionFetchFail'),
        )
      })
      .finally(() => setRetentionLoading(false))
  }

  const backendOk = health?.status === 'ok'

  return (
    <>
      <PageHeader
        title={t('admin.systemTitle')}
        subtitle={
          health
            ? t('admin.systemSubtitleLive', {
                version: health.version,
                storage: health.storage,
                rag: health.rag,
              })
            : loading
              ? t('admin.systemSubtitleLoading')
              : t('admin.systemSubtitleIdle')
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={loadHealth} disabled={loading}>
              {t('common.refresh')}
            </Button>
            {backendOk ? (
              <span className="flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5" /> {t('admin.apiLive')}
              </span>
            ) : (
              <span className="flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                <AlertTriangle className="h-3.5 w-3.5" /> {healthError ? t('admin.apiDown') : t('admin.healthPending')}
              </span>
            )}
          </div>
        }
      />

      <div className="mb-5 overflow-hidden rounded-[1.25rem] bg-gradient-to-r from-slate-950 via-emerald-950 to-slate-900 px-5 py-4 text-white shadow-soft">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-300/90">{t('admin.systemTitle')}</p>
        <p className="mt-1 text-sm text-slate-300">
          {health
            ? t('admin.systemSubtitleLive', {
                version: health.version,
                storage: health.storage,
                rag: health.rag,
              })
            : loading
              ? t('admin.systemSubtitleLoading')
              : t('admin.systemSubtitleIdle')}
        </p>
      </div>

      <Card className="mb-6">
        <CardHeader title="FastAPI /health" subtitle={t('admin.sysHealthSub')} icon={<Server className="h-5 w-5" />} />
        {loading && !health && !healthError && (
          <p className="px-5 pb-5 text-sm text-slate-500">{t('admin.sysQuerying')}</p>
        )}
        {healthError && (
          <p className="px-5 pb-5 text-sm text-amber-800">{healthError}</p>
        )}
        {health && (
          <dl className="grid gap-3 px-5 pb-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div><dt className="text-xs text-slate-500">status</dt><dd className="font-mono font-medium text-navy-900">{health.status}</dd></div>
            <div><dt className="text-xs text-slate-500">mode</dt><dd className="font-mono font-medium text-navy-900">{health.mode}</dd></div>
            <div><dt className="text-xs text-slate-500">version</dt><dd className="font-mono font-medium text-navy-900">{health.version}</dd></div>
            <div><dt className="text-xs text-slate-500">storage</dt><dd className="font-mono font-medium text-navy-900">{health.storage}</dd></div>
            <div><dt className="text-xs text-slate-500">rag</dt><dd className="font-mono font-medium text-navy-900">{health.rag}</dd></div>
            {health.rag_embedding ? (
              <div data-testid="rag-embedding">
                <dt className="text-xs text-slate-500">{t('admin.ragEmbeddingLabel')}</dt>
                <dd className="font-medium text-navy-900">
                  {health.rag_embedding.active !== 'hash'
                    ? t('admin.ragEmbeddingBge', { model: health.rag_embedding.model })
                    : t('admin.ragEmbeddingHash')}
                </dd>
              </div>
            ) : null}
            {health.rag_store ? (
              <div><dt className="text-xs text-slate-500">{t('admin.ragStoreLabel')}</dt><dd className="font-mono font-medium text-navy-900">{health.rag_store}</dd></div>
            ) : null}
            {health.rag_embedding?.fell_back ? (
              <div className="sm:col-span-2 lg:col-span-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-inset ring-amber-200" role="alert" data-testid="rag-embedding-fallback">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="text-sm">{t('admin.ragEmbeddingFallback')}</p>
                  {health.rag_embedding.warning ? (
                    <p className="mt-1 break-all font-mono text-xs text-amber-800">{health.rag_embedding.warning}</p>
                  ) : null}
                </div>
              </div>
            ) : null}
            {health.deployment_mode === 'protected' && health.encryption_at_rest === 'none' ? (
              <div className="sm:col-span-2 lg:col-span-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-inset ring-amber-200" role="alert" data-testid="files-not-encrypted">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="text-sm">{t('admin.filesNotEncrypted')}</p>
              </div>
            ) : null}
            <div><dt className="text-xs text-slate-500">job_backend</dt><dd className="font-mono font-medium text-navy-900">{health.job_backend}</dd></div>
            <div><dt className="text-xs text-slate-500">auth_enabled</dt><dd className="font-mono font-medium text-navy-900">{String(health.auth_enabled)}</dd></div>
            <div><dt className="text-xs text-slate-500">vision_endpoint</dt><dd className="font-mono font-medium text-navy-900">{String(health.vision_endpoint)}</dd></div>
            {health.deployment_mode != null ? (
              <div><dt className="text-xs text-slate-500">deployment_mode</dt><dd className="font-mono font-medium text-navy-900">{health.deployment_mode}</dd></div>
            ) : null}
            {health.smtp_configured != null ? (
              <div><dt className="text-xs text-slate-500">smtp_configured</dt><dd className="font-mono font-medium text-navy-900">{String(health.smtp_configured)}</dd></div>
            ) : null}
            {health.demo_apis_enabled != null ? (
              <div><dt className="text-xs text-slate-500">demo_apis_enabled</dt><dd className="font-mono font-medium text-navy-900">{String(health.demo_apis_enabled)}</dd></div>
            ) : null}
            {health.self_registration_enabled != null ? (
              <div><dt className="text-xs text-slate-500">self_registration_enabled</dt><dd className="font-mono font-medium text-navy-900">{String(health.self_registration_enabled)}</dd></div>
            ) : null}
            {health.rate_limit_backend != null ? (
              <div><dt className="text-xs text-slate-500">rate_limit_backend</dt><dd className="font-mono font-medium text-navy-900">{health.rate_limit_backend}</dd></div>
            ) : null}
            {health.vlm_enabled != null ? (
              <div><dt className="text-xs text-slate-500">vlm_enabled</dt><dd className="font-mono font-medium text-navy-900">{String(health.vlm_enabled)}</dd></div>
            ) : null}
            {health.llm_provider != null ? (
              <div><dt className="text-xs text-slate-500">llm_provider</dt><dd className="font-mono font-medium text-navy-900">{health.llm_provider}</dd></div>
            ) : null}
            {health.sqlite_path ? (
              <div className="sm:col-span-2"><dt className="text-xs text-slate-500">sqlite_path</dt><dd className="break-all font-mono text-xs text-navy-800">{health.sqlite_path}</dd></div>
            ) : null}
            {health.quarantine_root ? (
              <div className="sm:col-span-2"><dt className="text-xs text-slate-500">quarantine_root</dt><dd className="break-all font-mono text-xs text-navy-800">{health.quarantine_root}</dd></div>
            ) : null}
            {health.note ? (
              <div className="sm:col-span-2 lg:col-span-3"><dt className="text-xs text-slate-500">note</dt><dd className="text-slate-600">{health.note}</dd></div>
            ) : null}
          </dl>
        )}
      </Card>

      <ModelReadinessCard readiness={readiness} error={readinessError} loading={loading} />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 ring-1 ring-inset ring-amber-200">
          {t('admin.demoFiction')}
        </span>
        <p className="text-xs text-slate-500">{t('admin.servicesDemoNote')}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {SERVICES.map((s) => (
          <Card key={s.key} className="p-4">
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold text-navy-900">{t(`services.${s.key}`)}</p>
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                {t('admin.illustrative')}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{t(`services.${s.detailKey}`)}</p>
          </Card>
        ))}
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title={t('admin.gpuTitle')}
            subtitle={t('admin.gpuSubtitle')}
            icon={<Cpu className="h-5 w-5" />}
          />
          <div className="px-5 pb-5">
            <div
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-amber-200 bg-amber-50/40 px-4 text-center"
              style={{ height: 140 }}
            >
              <p className="text-sm font-medium text-amber-950">{t('dashboard.gpuTelemetryUnavailable')}</p>
              <p className="mt-1 text-xs text-amber-800/80">{t('dashboard.gpuTelemetryHint')}</p>
            </div>
          </div>
        </Card>

        <div className="space-y-4">
          <StatCard
            label={t('admin.sysLatency')}
            value="—"
            icon={<Timer className="h-5 w-5" />}
            tone="amber"
            hint={t('admin.sysLatencyHint')}
          />
          <StatCard
            label={t('admin.sysThroughput')}
            value="—"
            icon={<Zap className="h-5 w-5" />}
            tone="teal"
            hint={t('admin.sysThroughputHint')}
          />
          <StatCard
            label={t('admin.sysQueue')}
            value={health?.job_backend ? String(health.job_backend) : '—'}
            icon={<ListOrdered className="h-5 w-5" />}
            tone="violet"
            hint={
              health?.job_backend
                ? `job_backend=${health.job_backend} (health)`
                : t('admin.sysQueueHint')
            }
          />
        </div>
      </div>

      <Card className="mb-6">
        <CardHeader
          title={t('admin.retentionTitle')}
          subtitle={t('admin.retentionSub')}
          icon={<Timer className="h-5 w-5" />}
        />
        <div className="flex flex-wrap gap-2 px-5 pb-3">
          <Button variant="secondary" size="sm" disabled={retentionLoading} onClick={loadRetentionDryRun}>
            {retentionLoading ? t('admin.retentionPlanLoading') : t('admin.retentionPlan')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={!retentionPlan || retentionLoading}
            onClick={() => setApplyOpen(true)}
          >
            {t('admin.retentionApply')}
          </Button>
        </div>
        {retentionError && <p className="px-5 pb-4 text-sm text-amber-800">{retentionError}</p>}
        {retentionPlan && (
          <dl className="grid gap-2 px-5 pb-5 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">planned actions</dt>
              <dd className="font-mono">{retentionPlan.planned.length}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">blocked</dt>
              <dd className="font-mono">{retentionPlan.skipped_blocked.length}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">temp cleanup (dry-run)</dt>
              <dd className="font-mono">{retentionPlan.temp_cleanup_would_remove ?? '—'}</dd>
            </div>
            {retentionPlan.policy && (
              <div className="sm:col-span-2 text-xs text-slate-600">
                policy: dicom_days={String(retentionPlan.policy.dicom_days)} · reports_days=
                {String(retentionPlan.policy.reports_days)} · temp_hours={retentionPlan.policy.temp_hours}
              </div>
            )}
          </dl>
        )}
      </Card>

      <Modal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        title={t('admin.retentionConfirmTitle')}
      >
        <p className="text-sm text-slate-700">
          {t('admin.retentionConfirmBody')}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => setApplyOpen(false)}>
            {t('admin.retentionCancel')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={applying}
            onClick={() => {
              setApplying(true)
              void applyRetentionPlan()
                .then((res) => {
                  setRetentionPlan(res)
                  setApplyOpen(false)
                })
                .catch((err) =>
                  setRetentionError(err instanceof Error ? err.message : t('admin.retentionApplyFail')),
                )
                .finally(() => setApplying(false))
            }}
          >
            {applying ? t('admin.retentionApplying') : t('admin.retentionApplyConfirm')}
          </Button>
        </div>
      </Modal>

      <Card className="mt-6">
        <CardHeader title={t('admin.deploymentsTitle')} subtitle={t('admin.deploymentsEmptySub')} icon={<Rocket className="h-5 w-5" />} />
        <p className="px-5 pb-5 text-sm text-slate-500">{t('admin.deploymentsEmptyBody')}</p>
      </Card>
      <p className="mt-4 flex items-center gap-2 text-xs text-slate-400">
        <Gauge className="h-3.5 w-3.5" /> {t('admin.sysLiveHint')}
      </p>
    </>
  )
}
