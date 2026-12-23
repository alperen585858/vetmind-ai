import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import {
  ChevronRight,
  FilePlus2,
  FolderOpen,
  Timer,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { CaseTable } from '../../../shared/ui/CaseTable'
import { EmptyState } from '../../../shared/ui/EmptyState'
import { getClinicDashboard } from '../../../shared/api'
import type { ClinicDashboardStats } from '../../../shared/types'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { OnTheWay } from './OnTheWay'
import { TodoList } from './TodoList'
import { VetPipeline } from './VetPipeline'
import { useVetOverview } from './useVetOverview'
import { usePageParts } from '../../../shared/shell/PageParts'

/** "27.11.2026 Cuma" for the top-left corner of the welcome card. */
function formatClinicDate(intlLocale: string, d = new Date()) {
  const date = d.toLocaleDateString(intlLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })
  const weekday = d.toLocaleDateString(intlLocale, { weekday: 'long' })
  return `${date} ${weekday}`
}

export function VetDashboard() {
  const { AnalysisTasksBanner, CareBoard, PacsInboxCard } = usePageParts()
  const { user } = useApp()
  const { t, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
  const [stats, setStats] = useState<ClinicDashboardStats | null>(null)

  const { overview, error: overviewError, reload } = useVetOverview()

  useEffect(() => {
    void getClinicDashboard({})
      .then(setStats)
      .catch(() => setStats(null))
  }, [])

  // Counted on the server over every visible case (#368); the hero and the cards use one answer.
  const review = overview?.pipeline.review
  const urgent = stats?.urgent_cases ?? 0
  const todoTotal = overview?.todo_total ?? 0
  const todos = useMemo(
    () => (overview?.todos ?? []).map((td) => ({ kind: td.kind, c: summaryToVetCase(td.case) })),
    [overview],
  )
  const onTheWay = useMemo(() => (overview?.on_the_way ?? []).map(summaryToVetCase), [overview])
  const sent = overview ? overview.weeks.reduce((n, week) => n + week.count, 0) : null
  const recent = useMemo(() => (overview?.recent ?? []).map(summaryToVetCase), [overview])

  return (
    <div className="space-y-4">
      <AnalysisTasksBanner />

      {/* Welcome + primary actions */}
      <div className="vm-hero relative overflow-hidden rounded-[1.5rem] bg-[color:var(--vm-midnight,#0b1728)] text-white shadow-[0_20px_50px_-28px_rgba(11,23,40,0.55)]">
        <div
          aria-hidden
          className="vm-hero-glow pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_15%_0%,rgba(45,212,191,0.35),transparent_50%),radial-gradient(ellipse_at_100%_80%,rgba(14,165,233,0.2),transparent_45%)]"
        />
        {/* Photo fades into the card — mask avoids a hard vertical seam */}
        <div
          className="vm-hero-photo pointer-events-none absolute inset-y-0 right-0 hidden w-[52%] max-w-[380px] sm:block [mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)]"
          aria-hidden
        >
          <img src="/dashboard-hero-dog.jpg" alt="" className="h-full w-full scale-[1.06] object-cover object-[58%_12%] opacity-90" />
          <div className="vm-hero-glow absolute inset-0 bg-gradient-to-r from-[color:var(--vm-midnight,#0b1728)] via-[color:var(--vm-midnight,#0b1728)]/55 to-transparent" />
        </div>
        <div className="vm-hero-text relative flex min-h-[188px] items-center p-5 sm:p-7">
          <div className="min-w-0 sm:max-w-[60%]">
            <p className="text-xs font-semibold tabular-nums tracking-wide text-teal-300/90">{formatClinicDate(intlLocale)}</p>
            <p className="mt-1 font-display text-xl font-bold tracking-tight sm:text-[1.7rem]">
              {t('dashboard.welcomeNamed', { name: user?.name ?? '' })}
            </p>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">
              {overview ? (
                <>
                  {t('dashboard.heroInReview', { count: review ?? 0 })}{' '}
                  {todoTotal ? (
                    <span className="font-semibold text-white">{t('dashboard.heroTodo', { count: todoTotal })}</span>
                  ) : (
                    t('dashboard.heroAllClear')
                  )}
                </>
              ) : null}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav('/vakalar/yeni')}>
                {t('dashboard.heroNewCase')}
              </Button>
              <Button size="sm" variant="onDark" icon={<FolderOpen className="h-4 w-4" />} onClick={() => nav('/vakalar')}>
                {t('dashboard.heroMyCases')}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {overviewError ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{t('dashboard.overviewLoadFailed')}</span>
          <Button size="sm" variant="secondary" onClick={reload}>
            {t('common.retry')}
          </Button>
        </div>
      ) : null}

      {/* Where the cases are */}
      <VetPipeline counts={overview?.pipeline ?? null} />

      {/* Only shown when something urgent is open */}
      {urgent > 0 ? (
        <LocalizedLink
          to="/vakalar?acil=1"
          className="vm-fade-up flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-sm text-rose-800 transition hover:bg-rose-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
            <Timer className="h-4 w-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 font-medium">{t('dashboard.urgentBanner', { count: urgent })}</span>
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
        </LocalizedLink>
      ) : null}

      <h1 className="sr-only">{t('nav.dashboard')}</h1>

      {/* Critical results to confirm and follow-up studies that are due */}
      <CareBoard />

      {/* Studies the clinic's PACS sent (only when there are some) */}
      <PacsInboxCard />

      <div className="vm-fade-up grid grid-cols-1 gap-x-12 gap-y-8 px-1 py-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="vet-todo-title">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h2 id="vet-todo-title" className="flex items-center gap-2 font-display text-lg font-semibold text-navy-900">
              {t('dashboard.todoTitle')}
              {todoTotal ? (
                <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{todoTotal}</span>
              ) : null}
            </h2>
            {todoTotal > todos.length ? (
              <LocalizedLink to="/vakalar" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
                {t('dashboard.viewAll')}
              </LocalizedLink>
            ) : null}
          </div>
          {overview ? <TodoList todos={todos} /> : null}
        </section>
        <section aria-labelledby="vet-way-title">
          <h2 id="vet-way-title" className="mb-1 font-display text-lg font-semibold text-navy-900">
            {t('dashboard.onTheWayTitle')}
          </h2>
          {overview ? <OnTheWay cases={onTheWay} /> : null}
        </section>
      </div>

      {/* Latest cases */}
      <Card>
        <CardHeader
          title={t('dashboard.recentCasesTitle')}
          subtitle={sent == null ? t('dashboard.recentCasesHint') : t('dashboard.weeksLine', { n: sent })}
          action={
            <LocalizedLink to="/vakalar" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
              {t('dashboard.viewAll')}
            </LocalizedLink>
          }
        />
        {!overview ? null : recent.length === 0 ? (
          <EmptyState
            compact
            icon={<FolderOpen className="h-5 w-5" />}
            title={t('dashboard.recentCasesEmpty')}
            text={t('dashboard.recentCasesEmptyHint')}
          />
        ) : (
          // Same table as the case list and the radiologist worklist.
          <CaseTable cases={recent} />
        )}
      </Card>
    </div>
  )
}
