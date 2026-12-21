import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronRight, RefreshCw } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useCaseListCounts } from '../../../shared/hooks/useCaseListCounts'
import { useRecentCases } from '../../../shared/hooks/useRecentCases'
import { fetchBackendHealth, fetchRadiologistPayoutLedger, type BackendHealth } from '../../../shared/api'
import { fetchCaseTrend } from '../../../shared/api/cases'
import { fmtDate } from '../../../shared/lib/format'
import type { BackendRadiologistPayoutLedger } from '../../../shared/types'
import { Button } from '../../../shared/ui/Button'
import { Card } from '../../../shared/ui/Card'
import { PageHeader } from '../../../shared/ui/PageHeader'
import { StatusBadge } from '../../../shared/ui/StatusBadge'
import { adminSteps, adminTodos, weekTotals, type AdminStep } from './adminHome'
import { ClinicActivityList } from './ClinicActivityList'

const STEPS: AdminStep[] = ['preparing', 'review', 'approved', 'problem']

type Live = {
  health: BackendHealth | null
  payouts: BackendRadiologistPayoutLedger | null
  week: { created: number; approved: number } | null
}

/**
 * Admin home: does the system run, where are the cases, what needs the admin. A work screen on
 * purpose: no photo, animals or pastel tiles (owner, 2026-12-22). Technical details are on the
 * system page. Cases are not links: the admin may not open them.
 */
export function AdminDashboard() {
  const { t, locale, intlLocale } = useLocale()
  const { counts, error: countsError, reload: reloadCounts } = useCaseListCounts()
  const { rows: recent, error: recentError, reload: reloadRecent } = useRecentCases(5)
  const [live, setLive] = useState<Live | null>(null)

  const loadLive = useCallback(async () => {
    const [health, payouts, days] = await Promise.all([
      fetchBackendHealth().catch(() => null),
      fetchRadiologistPayoutLedger().catch(() => null),
      fetchCaseTrend(7).catch(() => null),
    ])
    setLive({ health, payouts, week: days && weekTotals(days) })
  }, [])
  useEffect(() => {
    void loadLive()
  }, [loadLive])

  const reload = () => {
    reloadCounts()
    reloadRecent()
    void loadLive()
  }

  const loading = !live || (!counts && !countsError)
  const incomplete = !loading && Boolean(countsError || recentError || !live.health || !live.payouts || !live.week)
  const steps = counts ? adminSteps(counts) : null
  const todos = loading ? [] : adminTodos(counts, live.payouts, live.health)
  const systemOk = live?.health?.status === 'ok'
  const n = (value: number) => value.toLocaleString(intlLocale)

  const running = systemOk ? 'dashboard.adminSystemOk' : live?.health ? 'dashboard.adminSystemTrouble' : 'dashboard.adminSystemUnknown'
  const cell = 'px-5 py-3 align-middle'

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('nav.systemSummary')}
        subtitle={
          loading ? (
            t('common.loading')
          ) : (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={`inline-flex items-center gap-1.5 font-semibold ${systemOk ? 'text-emerald-800' : 'text-rose-700'}`}>
                {systemOk ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <AlertTriangle className="h-4 w-4" aria-hidden />}
                {t(running)}
              </span>
              {live.health?.mode === 'mock' ? <span>{t('dashboard.adminAiTrial')}</span> : null}
            </span>
          )
        }
        actions={
          <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={reload}>
            {t('common.refresh')}
          </Button>
        }
      />

      {incomplete ? (
        <p role="alert" className="rounded-vm border border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          {t('dashboard.adminLoadFailed')}
        </p>
      ) : null}

      <section aria-labelledby="admin-cases-title">
        <h2 id="admin-cases-title" className="sr-only">
          {t('dashboard.adminCasesTitle')}
        </h2>
        <Card className="overflow-hidden">
          <dl className="-mb-px -mr-px grid grid-cols-2 lg:grid-cols-4">
            {STEPS.map((id) => (
              <div key={id} className="flex flex-col border-b border-r border-slate-200 px-5 py-4">
                <dt className="text-sm font-medium text-slate-600">{t(`dashboard.adminStep.${id}`)}</dt>
                <dd className="mt-1 text-3xl font-semibold tabular-nums text-navy-900">{steps ? n(steps[id]) : t('common.dash')}</dd>
                <dd className={`mt-1 text-sm ${id === 'review' && counts?.overdue ? 'font-medium text-rose-700' : 'text-slate-600'}`}>
                  {id === 'review' && counts?.overdue
                    ? t('dashboard.adminLate', { count: n(counts.overdue) })
                    : t(`dashboard.adminStepHint.${id}`)}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      </section>

      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-200 px-5 py-4 text-base font-semibold text-navy-900">{t('dashboard.todoTitle')}</h2>
        {todos.length ? (
          <ul className="divide-y divide-slate-200">
            {todos.map((todo) => (
              <li key={todo.kind} className="flex flex-col gap-x-6 gap-y-1 px-5 py-3 sm:flex-row sm:items-center">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-navy-900">
                    {t(`dashboard.adminTodo.${todo.kind}.title`, { count: n(todo.count) })}
                  </span>
                  <span className="mt-0.5 block text-sm text-slate-600">
                    {t(`dashboard.adminTodo.${todo.kind}.text`, {
                      amount: n(todo.amount ?? 0),
                      currency: live?.payouts?.currency ?? '',
                      people: todo.people ?? 0,
                    })}
                  </span>
                </span>
                <LocalizedLink
                  to={todo.to}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1 self-start text-sm font-semibold text-teal-700 hover:underline sm:self-auto"
                >
                  {t(`dashboard.adminTodo.${todo.kind}.button`)}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </LocalizedLink>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-sm text-slate-600">
            {t(loading ? 'common.loading' : incomplete ? 'dashboard.adminTodoUnknown' : 'dashboard.todoEmpty')}
          </p>
        )}
      </Card>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <ClinicActivityList />
        <Card className="overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-navy-900">{t('dashboard.adminRecentCases')}</h2>
            {live?.week ? (
              <p className="mt-0.5 text-sm text-slate-600">
                {t('dashboard.adminWeek', { created: n(live.week.created), approved: n(live.week.approved) })}
              </p>
            ) : null}
          </div>
          {recent?.length ? (
            <table className="w-full text-left text-sm">
              <thead className="sr-only sm:not-sr-only sm:table-header-group">
                <tr className="border-b border-slate-200 text-slate-600">
                  <th className={`${cell} font-medium`}>{t('dashboard.adminColCase')}</th>
                  <th className={`${cell} hidden font-medium sm:table-cell`}>{t('dashboard.adminColDate')}</th>
                  <th className={`${cell} font-medium`}>{t('dashboard.adminColStatus')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {recent.map((c) => (
                  <tr key={c.id}>
                    <td className={`${cell} max-w-[8rem] sm:max-w-[10rem]`}>
                      <span className="block truncate font-medium text-navy-900">{c.patient.name}</span>
                      <span className="block text-slate-600 sm:hidden">{fmtDate(c.createdAt, locale)}</span>
                      {c.clinic ? <span className="block truncate text-slate-600">{c.clinic}</span> : null}
                    </td>
                    <td className="hidden whitespace-nowrap px-5 py-3 text-slate-600 sm:table-cell">{fmtDate(c.createdAt, locale)}</td>
                    <td className={`${cell} text-right sm:text-left`}>
                      <StatusBadge status={c.status === 'revizyon' ? 'uzman_incelemesinde' : c.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="px-5 py-4 text-sm text-slate-600">
              {t(recent ? 'dashboard.adminNoCases' : recentError ? 'dashboard.adminRecentFailed' : 'common.loading')}
            </p>
          )}
        </Card>
      </div>
    </div>
  )
}
