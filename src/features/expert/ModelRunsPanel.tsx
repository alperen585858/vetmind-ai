import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { addModelDecision, fetchCaseModelRuns, fetchModelDecisions } from '../../shared/api'
import { durationText } from '../../shared/lib/durationText'
import { displayFindingDescription } from '../../shared/lib/displayClean'
import { useLocale } from '../../shared/shell/LocaleContext'
import { ProvenanceBanner } from '../../shared/ui/ProvenanceBanner'
import type { BackendCaseModelRuns, BackendModelDecision, BackendModelRun, ModelRunOutcome } from '../../shared/types'
import { ConflictDecision, conflictChoiceText, FindingDecision, MissedFindings, type SaveDecision } from './ModelDecisionControls'
import { ReadingTraceDetails } from './ReadingTraceDetails'
import { conflictThread, currentDecisions, findingThread, outdatedConflictDecisions } from './lib/modelDecisions'
import { comparableRuns, compareRows, overallSource, reportSource, sourceBadge, type RowKind, type SourceBadge } from './lib/modelRuns'

const OUTCOME_CLS: Record<ModelRunOutcome, string> = {
  findings: 'bg-sky-50 text-sky-800 ring-sky-200',
  no_findings: 'bg-slate-50 text-slate-700 ring-slate-200',
  inconclusive: 'bg-amber-50 text-amber-800 ring-amber-200',
  unsupported: 'bg-slate-100 text-slate-700 ring-slate-300',
  failed: 'bg-rose-50 text-rose-800 ring-rose-200',
  timed_out: 'bg-rose-50 text-rose-800 ring-rose-200',
  not_run: 'bg-white text-slate-500 ring-slate-200',
}

const SOURCE_CLS: Record<SourceBadge, string> = {
  real: 'bg-sky-50 text-sky-800 ring-sky-200',
  mock: 'bg-amber-50 text-amber-800 ring-amber-200',
  mixed: 'bg-violet-50 text-violet-800 ring-violet-200',
  manual: 'bg-slate-100 text-slate-700 ring-slate-300',
  unknown: 'bg-slate-100 text-slate-700 ring-slate-300',
  mismatch: 'bg-rose-50 text-rose-800 ring-rose-200',
}

const ROW_CLS: Record<RowKind, string> = {
  conflict: 'bg-rose-50 text-rose-800 ring-rose-200',
  differs: 'bg-amber-50 text-amber-800 ring-amber-200',
  single: 'bg-slate-50 text-slate-700 ring-slate-200',
  similar: 'bg-sky-50 text-sky-800 ring-sky-200',
  same: 'bg-sky-50 text-sky-800 ring-sky-200',
  only_model: 'bg-slate-50 text-slate-700 ring-slate-200',
}

function Chip({ cls, children }: { cls: string; children: React.ReactNode }) {
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${cls}`}>{children}</span>
}

/** What each model said on its own, side by side. The radiologist's decisions are stored apart:
 *  nothing here can change a run. */
export function ModelRunsPanel({ caseId }: { caseId: string }) {
  const { t, locale } = useLocale()
  const [entries, setEntries] = useState<BackendCaseModelRuns[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [jobId, setJobId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [decisions, setDecisions] = useState<BackendModelDecision[]>([])
  const [saveError, setSaveError] = useState(false)

  useEffect(() => {
    const ac = new AbortController()
    setEntries(null)
    setFailed(false)
    setJobId(null)
    setDecisions([])
    setSaveError(false)
    Promise.all([fetchCaseModelRuns(caseId, ac.signal), fetchModelDecisions(caseId, ac.signal)])
      .then(([list, made]) => {
        if (ac.signal.aborted) return
        setEntries(list)
        setDecisions(made)
      })
      .catch(() => {
        if (!ac.signal.aborted) setFailed(true)
      })
    return () => ac.abort()
  }, [caseId, attempt])

  const entry = entries?.find((e) => e.job_id === jobId) ?? reportSource(entries) ?? entries?.[0] ?? null
  const rows = useMemo(() => (entry ? compareRows(entry) : []), [entry])
  const columns = useMemo(() => (entry ? comparableRuns(entry) : []), [entry])

  if (failed)
    return (
      <div className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900 ring-1 ring-inset ring-rose-200" role="alert">
        {t('modelRuns.loadFailed')}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setAttempt((n) => n + 1)}>
          {t('modelRuns.retry')}
        </button>
      </div>
    )
  if (!entries)
    return (
      <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('modelRuns.loading')}
      </p>
    )
  if (!entry) return <p className="text-sm text-slate-500">{t('modelRuns.empty')}</p>

  const source = overallSource(entry.runs)
  const save: SaveDecision = async (input) => {
    setSaveError(false)
    try {
      const made = await addModelDecision(caseId, { ...input, job_id: entry.job_id })
      setDecisions((prev) => [...prev, made])
      return true
    } catch {
      setSaveError(true)
      return false
    }
  }
  const conflicts = rows.filter((r) => r.kind === 'conflict').length
  // Counted from the decisions on screen, so a new decision shows at once.
  const decided = rows.filter(
    (r) => r.conflictKey && currentDecisions(decisions.filter((d) => d.thread_id === conflictThread(entry.job_id, r.conflictKey!))).length,
  ).length
  return (
    <div className="space-y-4">
      {source !== 'real' ? <ProvenanceBanner kind={source} compact /> : null}
      <p className="text-xs leading-relaxed text-slate-500">{t('modelRuns.intro')}</p>

      {entries.length > 1 ? (
        <label className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          {t('modelRuns.analysis')}
          <select className="input w-auto py-1 text-xs" value={entry.job_id} onChange={(e) => setJobId(e.target.value)}>
            {entries.map((e, i) => (
              <option key={e.job_id} value={e.job_id}>
                {e.started_at ? new Date(e.started_at).toLocaleString(locale === 'en' ? 'en-GB' : 'tr-TR') : `#${entries.length - i}`}
                {e.is_latest ? ` · ${t('modelRuns.latest')}` : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <ul className="space-y-2" aria-label={t('modelRuns.models')}>
        {entry.runs.map((run) => (
          <RunCard key={run.run_id} run={run} />
        ))}
      </ul>

      {rows.length ? (
        <section aria-labelledby="model-compare-title" className="space-y-2">
          <h3 id="model-compare-title" className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            {t('modelRuns.compare')}
            {conflicts ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
                {t('modelRuns.conflictCount', { n: conflicts })}
                {decided ? <span className="text-emerald-700"> · {t('modelRuns.resolvedCount', { n: decided })}</span> : null}
              </span>
            ) : null}
          </h3>
          <ol className="space-y-2">
            {rows.map((row) => (
              <li key={row.key} className="rounded-xl p-3 ring-1 ring-slate-200" data-row-kind={row.kind}>
                <p className="flex flex-wrap items-center gap-1.5">
                  <Chip cls={ROW_CLS[row.kind]}>{t(`modelRuns.row.${row.kind}`)}</Chip>
                  <span className="text-[11px] text-slate-500">
                    {row.reasonCodes
                      .filter((code) => code !== 'multi_model' && code !== 'single_model')
                      .map((code) => t(`modelRuns.reason.${code}`))
                      .join(' · ')}
                  </span>
                </p>
                <dl className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(13rem,100%),1fr))] gap-2">
                  {columns.map((run) => (
                    <div key={run.run_id} className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-2">
                      <dt className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                        <span className="break-all font-mono">{run.model_id}</span>
                        <Chip cls={SOURCE_CLS[sourceBadge(run)]}>{t(`modelRuns.source.${sourceBadge(run)}`)}</Chip>
                      </dt>
                      <dd className="mt-1 text-sm leading-snug text-navy-900">
                        {row.cells[run.model_id]?.length ? (
                          row.cells[run.model_id]!.map((f) => (
                            <div key={f.finding_id} className="mb-1 last:mb-0">
                              <p>{displayFindingDescription(f.description)}</p>
                              <p className="text-[11px] text-slate-500">
                                {displayFindingDescription(f.anatomical_location)} · {t(`modelRuns.status.${f.finding_status}`)}
                                {f.laterality && f.laterality !== 'UNKNOWN' ? ` · ${t(`modelRuns.side.${f.laterality}`)}` : ''}
                                {typeof f.model_confidence === 'number'
                                  ? ` · ${t('modelRuns.confidence', { pct: (f.model_confidence * 100).toFixed(0) })}`
                                  : ''}
                              </p>
                              {f.uncertainty_note ? <p className="text-[11px] italic text-amber-800">{f.uncertainty_note}</p> : null}
                              {(() => {
                                const index = run.output?.findings.indexOf(f) ?? -1
                                if (index < 0) return null
                                const thread = findingThread(run.run_id, index)
                                return (
                                  <FindingDecision
                                    key={thread}
                                    run={run}
                                    index={index}
                                    history={decisions.filter((d) => d.thread_id === thread)}
                                    save={save}
                                  />
                                )
                              })()}
                            </div>
                          ))
                        ) : (
                          <span className="text-xs text-slate-500">{t('modelRuns.notReported')}</span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                {row.conflictKey ? (
                  <ConflictDecision
                    key={row.conflictKey}
                    models={columns.map((r) => r.model_id).filter((m) => row.cells[m]?.length)}
                    conflictKey={row.conflictKey}
                    history={decisions.filter((d) => d.thread_id === conflictThread(entry.job_id, row.conflictKey!))}
                    save={save}
                  />
                ) : null}
              </li>
            ))}
          </ol>
          <p className="text-[11px] text-slate-500">{t('modelRuns.compareNote')}</p>
        </section>
      ) : null}

      {(() => {
        const outdated = outdatedConflictDecisions(entry, decisions)
        if (!outdated.length) return null
        return (
          <section aria-labelledby="outdated-decisions-title" className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200" data-outdated-decisions={outdated.length}>
            <h3 id="outdated-decisions-title" className="text-xs font-semibold text-slate-700">
              {t('modelDecisions.conflict.outdatedTitle', { n: outdated.length })}
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-500">{t('modelDecisions.conflict.outdatedHelp')}</p>
            <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
              {outdated.map((d) => (
                <li key={d.decision_id}>
                  {new Date(d.created_at).toLocaleString(locale === 'en' ? 'en-GB' : 'tr-TR')} · {d.reviewer_id} · {conflictChoiceText(d, t)}
                  {d.note ? ` · ${d.note}` : ''}
                </li>
              ))}
            </ul>
          </section>
        )
      })()}
      <MissedFindings
        key={entry.job_id}
        runs={columns}
        history={decisions.filter((d) => d.kind === 'missed' && d.job_id === entry.job_id)}
        save={save}
      />
      <p className="text-[11px] text-slate-500">{t('modelDecisions.noTraining')}</p>
      {saveError ? (
        <p role="alert" className="rounded-lg bg-rose-50 p-2 text-xs text-rose-900 ring-1 ring-inset ring-rose-200">
          {t('modelDecisions.saveFailed')}
        </p>
      ) : null}
    </div>
  )
}

function RunCard({ run }: { run: BackendModelRun }) {
  const { t } = useLocale()
  const source = sourceBadge(run)
  const duration = durationText(run.duration_ms)
  const coverage = run.output?.analysis_coverage
  const warnings = run.output?.warnings ?? []
  return (
    <li className="rounded-xl p-3 ring-1 ring-slate-200" data-run-outcome={run.outcome}>
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="break-all font-mono text-xs font-semibold text-navy-900">{run.model_id}</span>
        {run.model_version ? <span className="text-[11px] text-slate-500">{run.model_version}</span> : null}
        <Chip cls={SOURCE_CLS[source]}>{t(`modelRuns.source.${source}`)}</Chip>
        <span className="ml-auto">
          <Chip cls={OUTCOME_CLS[run.outcome]}>{t(`modelRuns.outcome.${run.outcome}`)}</Chip>
        </span>
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-slate-500">
        {run.outcome === 'findings' ? <span>{t('modelRuns.findingCount', { n: run.output?.findings.length ?? 0 })}</span> : null}
        {duration ? <span>{t('modelRuns.duration', { d: duration })}</span> : null}
        {coverage ? (
          <span>{t('modelRuns.coverage', { seen: coverage.frames_visually_analyzed, total: coverage.frames_detected })}</span>
        ) : null}
        {run.not_run_reason ? <span>{t(`modelRuns.notRun.${run.not_run_reason}`)}</span> : null}
        {run.error ? (
          <span>
            {t(`modelRuns.error.${run.error.code}`)}
            {run.error.error_type ? ` (${run.error.error_type})` : ''}
          </span>
        ) : null}
      </p>
      {run.outcome === 'no_findings' ? <p className="mt-1 text-[11px] text-amber-800">{t('modelRuns.notNormal')}</p> : null}
      {run.output && (run.output.findings.length || warnings.length) ? (
        <details className="mt-1.5 text-xs text-slate-600">
          <summary className="cursor-pointer text-[11px] text-slate-500 hover:text-navy-900">{t('modelRuns.original')}</summary>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {run.output.findings.map((f) => (
              <li key={f.finding_id}>
                {displayFindingDescription(f.description)} <span className="font-mono text-[10px] text-slate-400">{f.finding_code}</span>
              </li>
            ))}
            {warnings.map((w, i) => (
              <li key={i} className="text-slate-500">
                {w}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {run.reading_trace?.batches.length ? (
        <ReadingTraceDetails trace={run.reading_trace} output={run.output?.findings ?? []} />
      ) : null}
    </li>
  )
}
