import { useCallback, useEffect, useState } from 'react'
import { Activity, CheckCircle2, Users } from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import { useCaseListCounts } from '../../../shared/hooks/useCaseListCounts'
import { useRecentCases } from '../../../shared/hooks/useRecentCases'
import { fetchBackendHealth, fetchRadiologistPayoutLedger, type BackendHealth } from '../../../shared/api'
import { fetchCaseTrend } from '../../../shared/api/cases'
import { fmtDate } from '../../../shared/lib/format'
import type { BackendRadiologistPayoutLedger } from '../../../shared/types'
import { Button } from '../../../shared/ui/Button'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { StatusBadge } from '../../../shared/ui/StatusBadge'
import { WelcomeHero } from '../../../shared/ui/WelcomeHero'
import { adminSteps, adminTodos, weekTotals, type AdminStep } from './adminHome'
import { ClinicActivityList } from './ClinicActivityList'

const STEPS: { id: AdminStep; tone: string }[] = [
  { id: 'preparing', tone: 'bg-violet-50' },
  { id: 'review', tone: 'bg-amber-50' },
  { id: 'approved', tone: 'bg-emerald-50' },
  { id: 'problem', tone: 'vm-step-problem bg-rose-50' },
]

type Live = {
  health: BackendHealth | null
  payouts: BackendRadiologistPayoutLedger | null
  week: { created: number; approved: number } | null
}

/**
 * Admin home: does the system run, where are the cases, what needs the admin. Technical details
 * are on the system page. Cases are not links: the admin may not open them.
 */
export function AdminDashboard() {
  const { user } = useApp()
  const { t, locale, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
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

  const retry = () => {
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

  return (
    <div className="space-y-4">
      <WelcomeHero
        name={user?.name ?? ''}
        actions={
          <>
            <Button size="sm" icon={<Users className="h-4 w-4" />} onClick={() => nav('/kullanicilar')}>
              {t('dashboard.adminUsersButton')}
            </Button>
            <Button size="sm" variant="onDark" icon={<Activity className="h-4 w-4" />} onClick={() => nav('/sistem')}>
              {t('admin.system')}
            </Button>
          </>
        }
      >
        {loading ? null : (
          <>
            {t(systemOk ? 'dashboard.adminSystemOk' : live.health ? 'dashboard.adminSystemTrouble' : 'dashboard.adminSystemUnknown')}{' '}
            {todos.length ? (
              <span className="font-semibold text-white">{t('dashboard.adminTodoCount', { count: todos.length })}</span>
            ) : incomplete ? null : (
              t('dashboard.todoEmpty')
            )}
            {live.health?.mode === 'mock' ? <> {t('dashboard.adminAiTrial')}</> : null}
          </>
        )}
      </WelcomeHero>

      {incomplete ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{t('dashboard.adminLoadFailed')}</span>
          <Button size="sm" variant="secondary" onClick={retry}>
            {t('common.retry')}
          </Button>
        </div>
      ) : null}

      <section aria-labelledby="admin-cases-title" className="vm-steps rounded-2xl border border-slate-200/80 bg-surface-elevated p-2 shadow-soft">
        <h2 id="admin-cases-title" className="sr-only">
          {t('dashboard.adminCasesTitle')}
        </h2>
        <ol className="grid grid-cols-2 gap-1 lg:grid-cols-4">
          {STEPS.map((s) => (
            <li key={s.id} className={`min-w-0 rounded-xl ${s.tone}`}>
              <div className="flex h-full px-4 py-3">
                <span className="min-w-0">
                  <span className="block font-display text-2xl font-semibold leading-none tabular-nums text-navy-900">
                    {steps ? n(steps[s.id]) : t('common.dash')}
                  </span>
                  <span className="mt-1 block text-sm font-medium leading-tight text-slate-700">{t(`dashboard.adminStep.${s.id}`)}</span>
                  <span className="hidden text-xs leading-tight text-slate-600 sm:block">{t(`dashboard.adminStepHint.${s.id}`)}</span>
                </span>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <div className="grid gap-x-12 gap-y-8 px-1 py-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="admin-todo-title">
          <h2 id="admin-todo-title" className="mb-1 font-display text-lg font-semibold text-navy-900">
            {t('dashboard.todoTitle')}
          </h2>
          {todos.length ? (
            <ul className="divide-y divide-slate-200">
              {todos.map((todo) => (
                <li key={todo.kind} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:gap-6">
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-base font-semibold text-navy-900">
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
                  <Button
                    className="shrink-0 self-start sm:self-auto"
                    variant={todo === todos[0] ? 'primary' : 'secondary'}
                    onClick={() => nav(todo.to)}
                  >
                    {t(`dashboard.adminTodo.${todo.kind}.button`)}
                  </Button>
                </li>
              ))}
            </ul>
          ) : loading ? null : incomplete ? (
            <p className="py-3 text-sm text-slate-600">{t('dashboard.adminTodoUnknown')}</p>
          ) : (
            <p className="flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-4 text-sm text-emerald-800">
              <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden /> {t('dashboard.todoEmpty')}
            </p>
          )}
        </section>
        <ClinicActivityList />
      </div>

      <section aria-labelledby="admin-recent-title" className="px-1">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 id="admin-recent-title" className="font-display text-lg font-semibold text-navy-900">
            {t('dashboard.adminRecentCases')}
          </h2>
          {live?.week ? (
            <p className="text-sm text-slate-600">
              {t('dashboard.adminWeek', { created: n(live.week.created), approved: n(live.week.approved) })}
            </p>
          ) : null}
        </div>
        {recent?.length === 0 ? <p className="py-3 text-sm text-slate-600">{t('dashboard.adminNoCases')}</p> : null}
        <ul className="divide-y divide-slate-200">
          {(recent ?? []).map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-3">
              <span className="vm-species flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100">
                <SpeciesIcon3D species={c.patient.species} size={32} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-navy-900">{c.patient.name}</span>
                <span className="block truncate text-sm text-slate-600">
                  {[c.clinic, fmtDate(c.createdAt, locale)].filter(Boolean).join(' · ')}
                </span>
              </span>
              <StatusBadge status={c.status === 'revizyon' ? 'uzman_incelemesinde' : c.status} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
