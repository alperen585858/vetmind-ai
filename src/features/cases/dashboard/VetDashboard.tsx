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
import { WelcomeHero } from '../../../shared/ui/WelcomeHero'
import { getClinicDashboard } from '../../../shared/api'
import type { ClinicDashboardStats } from '../../../shared/types'
import { summaryToVetCase } from '../../../shared/lib/caseMapper'
import { OnTheWay } from './OnTheWay'
import { TodoList } from './TodoList'
import { VetPipeline } from './VetPipeline'
import { useVetOverview } from './useVetOverview'
import { usePageParts } from '../../../shared/shell/PageParts'

export function VetDashboard() {
  const { AnalysisTasksBanner, CareBoard, PacsInboxCard } = usePageParts()
  const { user } = useApp()
  const { t } = useLocale()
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
      <WelcomeHero
        name={user?.name ?? ''}
        actions={
          <>
            <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav('/vakalar/yeni')}>
              {t('dashboard.heroNewCase')}
            </Button>
            <Button size="sm" variant="onDark" icon={<FolderOpen className="h-4 w-4" />} onClick={() => nav('/vakalar')}>
              {t('dashboard.heroMyCases')}
            </Button>
          </>
        }
      >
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
      </WelcomeHero>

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

      {/* Critical results to confirm and follow-up studies that are due */}
      <CareBoard />

      {/* Studies the clinic's PACS sent (only when there are some) */}
      <PacsInboxCard />

      <div className="vm-fade-up grid gap-x-12 gap-y-8 px-1 py-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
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
