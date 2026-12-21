import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCheck2,
  ImageOff,
  Loader,
  RefreshCw,
  Stethoscope,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useCaseListCounts } from '../../../shared/hooks/useCaseListCounts'
import { useRecentCases } from '../../../shared/hooks/useRecentCases'
import { fetchBackendHealth, fetchRadiologistPayoutLedger, listClinicActivity, type BackendHealth } from '../../../shared/api'
import { fetchCaseTrend } from '../../../shared/api/cases'
import { fmtDate } from '../../../shared/lib/format'
import type { BackendRadiologistPayoutLedger, ClinicActivity } from '../../../shared/types'
import { Card } from '../../../shared/ui/Card'
import { StatusBadge } from '../../../shared/ui/StatusBadge'
import { adminSteps, adminTodos, dayPart, weekTotals, type AdminStep, type AdminTodo } from './adminHome'
import { ClinicActivityList } from './ClinicActivityList'

/** One colour per place, the same as elsewhere: lilac prepared, yellow radiologist, green approved, rose needs help. */
const STEPS: { id: AdminStep; tile: string; icon: LucideIcon }[] = [
  { id: 'preparing', tile: 'bg-violet-100 text-violet-900', icon: Loader },
  { id: 'review', tile: 'bg-amber-100 text-amber-900', icon: Stethoscope },
  { id: 'approved', tile: 'bg-emerald-100 text-emerald-900', icon: FileCheck2 },
  { id: 'problem', tile: 'bg-rose-100 text-rose-900', icon: AlertTriangle },
]

const TODO_LOOK: Record<AdminTodo['kind'], { tone: string; icon: LucideIcon }> = {
  overdue: { tone: 'bg-rose-600', icon: Clock },
  failed: { tone: 'bg-orange-700', icon: ImageOff },
  payout: { tone: 'bg-emerald-700', icon: Wallet },
  search: { tone: 'bg-violet-600', icon: BookOpen },
}

type Live = {
  health: BackendHealth | null
  payouts: BackendRadiologistPayoutLedger | null
  week: { created: number; approved: number } | null
  clinics: ClinicActivity[] | null
  clinicsFailed: boolean
  failed: boolean
}

/** The last value that loaded, so a failed refresh does not take away what was shown. */
function useLastLoaded<T>(value: T | null): T | null {
  const [last, setLast] = useState(value)
  if (value !== null && value !== last) setLast(value)
  return value ?? last
}

/**
 * Admin home: does the system run, where are the cases, what needs the admin. A work screen on
 * purpose, but a warm one: colour, no photo or animals (owner, 2026-12-22). Technical details
 * are on the system page. Cases are not links: the admin may not open them.
 */
export function AdminDashboard() {
  const { user } = useApp()
  const { t, locale, intlLocale } = useLocale()
  const { counts: freshCounts, error: countsError, reload: reloadCounts } = useCaseListCounts()
  const { rows: freshRecent, error: recentError, reload: reloadRecent } = useRecentCases(5)
  const counts = useLastLoaded(freshCounts)
  const recent = useLastLoaded(freshRecent)
  const [live, setLive] = useState<Live | null>(null)
  const [busy, setBusy] = useState(true)

  const loadLive = useCallback(async () => {
    setBusy(true)
    const [health, payouts, days, clinics] = await Promise.all([
      fetchBackendHealth().catch(() => null),
      fetchRadiologistPayoutLedger().catch(() => null),
      fetchCaseTrend(7).catch(() => null),
      listClinicActivity().catch(() => null),
    ])
    // The state of the system is only worth showing fresh; the rest keeps its last value.
    setLive((before) => ({
      health,
      payouts: payouts ?? before?.payouts ?? null,
      week: days ? weekTotals(days) : (before?.week ?? null),
      clinics: clinics ?? before?.clinics ?? null,
      clinicsFailed: !clinics,
      failed: !health || !payouts || !days || !clinics,
    }))
    setBusy(false)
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
  const incomplete = !loading && Boolean(countsError || recentError || live.failed)
  const steps = counts ? adminSteps(counts) : null
  const todos = loading ? [] : adminTodos(counts, live.payouts, live.health)
  // The health answer does not look at the database; the counts do.
  const systemOk = live?.health?.status === 'ok' && !countsError
  const n = (value: number) => value.toLocaleString(intlLocale)

  const running = systemOk ? 'dashboard.adminSystemOk' : live?.health ? 'dashboard.adminSystemTrouble' : 'dashboard.adminSystemUnknown'
  const cell = 'px-5 py-3 align-middle'

  return (
    <div className="space-y-5">
      <header className="relative overflow-hidden rounded-2xl bg-teal-700 px-6 py-7 text-white sm:px-8">
        {/* The V of the logo and its shadow, large and cut off by the edge. */}
        <svg viewBox="8 16 114 70" className="pointer-events-none absolute -bottom-6 -right-6 hidden h-[125%] sm:block" aria-hidden>
          <path className="fill-teal-800" d="M37.75 31.4L61.75 31.4L61.9 64.16L97.75 31.4L121.75 31.4L61 86L39 86Z" />
          <path className="fill-teal-400" d="M8 16h24l18 42 18-42h24L61 86H39Z" />
        </svg>
        <div className="relative sm:max-w-[65%]">
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
            {t(`dashboard.adminGreeting.${dayPart(new Date().getHours())}`, { name: user?.name ?? '' })}
          </h1>
          <p className="mt-2 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-base text-white">
            {loading ? (
              t('common.loading')
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5">
                  {systemOk ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <AlertTriangle className="h-5 w-5" aria-hidden />}
                  {t(running)}
                </span>
                {todos.length ? <strong className="font-bold">{t('dashboard.adminTodoCount', { count: todos.length })}</strong> : null}
                {live.health?.mode === 'mock' ? <span>{t('dashboard.adminAiTrial')}</span> : null}
              </>
            )}
          </p>
          <button
            type="button"
            onClick={reload}
            disabled={busy}
            className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-[10px] bg-white px-4 text-sm font-semibold text-teal-800 transition hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'motion-safe:animate-spin' : ''}`} aria-hidden />
            {t('common.refresh')}
          </button>
        </div>
      </header>

      {incomplete ? (
        <p role="alert" className="rounded-vm border border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          {t('dashboard.adminLoadFailed')}
        </p>
      ) : null}

      <section aria-labelledby="admin-cases-title">
        <h2 id="admin-cases-title" className="sr-only">
          {t('dashboard.adminCasesTitle')}
        </h2>
        <div className="overflow-hidden rounded-2xl">
          <dl className="grid grid-cols-2 gap-0.5 lg:grid-cols-4">
            {STEPS.map(({ id, tile, icon: Icon }) => (
              <div key={id} className={`flex flex-col px-5 py-4 ${tile}`}>
                <dt className="flex items-center justify-between gap-2 text-sm font-semibold">
                  {t(`dashboard.adminStep.${id}`)}
                  <Icon className="h-5 w-5 shrink-0" aria-hidden />
                </dt>
                <dd className="mt-1 font-display text-4xl font-bold tabular-nums">{steps ? n(steps[id]) : t('common.dash')}</dd>
                <dd className={`mt-1 text-sm ${id === 'review' && counts?.overdue ? 'font-bold' : ''}`}>
                  {id === 'review' && counts?.overdue
                    ? t('dashboard.adminLate', { count: n(counts.overdue) })
                    : t(`dashboard.adminStepHint.${id}`)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <Card className="overflow-hidden">
        <h2 className="border-b border-slate-200 px-5 py-4 font-display text-lg font-bold text-navy-900">{t('dashboard.todoTitle')}</h2>
        {todos.length ? (
          <ul className="divide-y divide-slate-200">
            {todos.map((todo) => {
              const { tone, icon: Icon } = TODO_LOOK[todo.kind]
              return (
                <li key={todo.kind} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white ${tone}`}>
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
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
                    className="ml-14 inline-flex min-h-[44px] shrink-0 basis-full items-center gap-1 text-sm font-semibold text-teal-700 hover:underline sm:ml-0 sm:basis-auto"
                  >
                    {t(`dashboard.adminTodo.${todo.kind}.button`)}
                    <ChevronRight className="h-4 w-4" aria-hidden />
                  </LocalizedLink>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="px-5 py-4 text-sm text-slate-600">
            {t(loading ? 'common.loading' : incomplete ? 'dashboard.adminTodoUnknown' : 'dashboard.todoEmpty')}
          </p>
        )}
      </Card>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        {live ? <ClinicActivityList rows={live.clinics} failed={live.clinicsFailed} /> : null}
        <Card className="overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-lg font-bold text-navy-900">{t('dashboard.adminRecentCases')}</h2>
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
