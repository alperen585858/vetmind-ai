import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FilePlus2,
  FileText,
  FolderOpen,
  MessageSquare,
  PencilLine,
  Timer,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { CaseTable } from '../../../shared/ui/CaseTable'
import { EmptyState } from '../../../shared/ui/EmptyState'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { getClinicDashboard } from '../../../shared/api'
import { AnalysisTasksBanner } from '../../analysis/AnalysisTaskWidgets'
import { PacsInboxCard } from '../../pacs/PacsInboxCard'
import { CareBoard } from '../../care/CareBoard'
import type { ClinicDashboardStats, VetCase } from '../../../shared/types'
import { CaseFlowChart, SpeciesMixCard } from './VetCharts'
import { VetPipeline } from './VetPipeline'
import { latestCases, overviewCounts } from './vetDashboardStats'

const TODO_META: Record<TodoKind, { short: string; icon: ReactElement; tone: string }> = {
  failed: { short: 'dashboard.todoShortFailed', icon: <AlertTriangle className="h-3.5 w-3.5" aria-hidden />, tone: 'bg-rose-100 text-rose-700' },
  messages: { short: 'dashboard.todoShortMessages', icon: <MessageSquare className="h-3.5 w-3.5" aria-hidden />, tone: 'bg-sky-100 text-sky-700' },
  report: { short: 'dashboard.todoShortReport', icon: <FileText className="h-3.5 w-3.5" aria-hidden />, tone: 'bg-emerald-100 text-emerald-700' },
  draft: { short: 'dashboard.todoShortDraft', icon: <PencilLine className="h-3.5 w-3.5" aria-hidden />, tone: 'bg-amber-100 text-amber-700' },
}

/** "27.11.2026 Cuma" for the top-left corner of the welcome card. */
function formatClinicDate(intlLocale: string, d = new Date()) {
  const date = d.toLocaleDateString(intlLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })
  const weekday = d.toLocaleDateString(intlLocale, { weekday: 'long' })
  return `${date} ${weekday}`
}

type TodoKind = 'failed' | 'messages' | 'report' | 'draft'

/** What the vet has to do next, most pressing first (from the synced case list). */
export function buildVetTodos(cases: VetCase[]): { kind: TodoKind; c: VetCase }[] {
  const out: { kind: TodoKind; c: VetCase }[] = []
  for (const c of cases) {
    if (c.status === 'analiz_basarisiz') out.push({ kind: 'failed', c })
    else if ((c.unreadMessages ?? 0) > 0) out.push({ kind: 'messages', c })
    else if (c.status === 'onaylandi' && !c.reportDeliveredAt) out.push({ kind: 'report', c })
    else if (c.status === 'taslak') out.push({ kind: 'draft', c })
  }
  const rank: Record<TodoKind, number> = { failed: 0, messages: 1, report: 2, draft: 3 }
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || Date.parse(b.c.createdAt) - Date.parse(a.c.createdAt))
}

export function VetDashboard() {
  const { cases, user, refreshBackendCases } = useApp()
  const { t, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
  const [stats, setStats] = useState<ClinicDashboardStats | null>(null)

  useEffect(() => {
    void refreshBackendCases()
  }, [refreshBackendCases])

  useEffect(() => {
    void getClinicDashboard({})
      .then(setStats)
      .catch(() => setStats(null))
  }, [])

  // Same count as the "With the radiologist" card below, so the two never disagree.
  const review = useMemo(() => overviewCounts(cases).review, [cases])
  const urgent =
    stats?.urgent_cases ??
    cases.filter((c) => (c.priority === 'STAT' || c.priority === 'Acil') && !['onaylandi', 'reddedildi'].includes(c.status))
      .length
  const todos = useMemo(() => buildVetTodos(cases), [cases])
  const recent = useMemo(() => latestCases(cases), [cases])

  return (
    <div className="space-y-4">
      <AnalysisTasksBanner />

      {/* Welcome + primary actions */}
      <div className="relative overflow-hidden rounded-[1.5rem] bg-[color:var(--vm-midnight,#0b1728)] text-white shadow-[0_20px_50px_-28px_rgba(11,23,40,0.55)]">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_15%_0%,rgba(45,212,191,0.35),transparent_50%),radial-gradient(ellipse_at_100%_80%,rgba(14,165,233,0.2),transparent_45%)]"
        />
        {/* Photo fades into the card — mask avoids a hard vertical seam */}
        <div
          className="pointer-events-none absolute inset-y-0 right-0 hidden w-[52%] max-w-[380px] sm:block [mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.55)_28%,black_52%)]"
          aria-hidden
        >
          <img src="/dashboard-hero-dog.jpg" alt="" className="h-full w-full scale-[1.06] object-cover object-[58%_12%] opacity-90" />
          <div className="absolute inset-0 bg-gradient-to-r from-[color:var(--vm-midnight,#0b1728)] via-[color:var(--vm-midnight,#0b1728)]/55 to-transparent" />
        </div>
        <div className="relative flex min-h-[188px] items-center p-5 sm:p-7">
          <div className="min-w-0 sm:max-w-[60%]">
            <p className="text-xs font-semibold tabular-nums tracking-wide text-teal-300/90">{formatClinicDate(intlLocale)}</p>
            <p className="mt-1 font-display text-xl font-bold tracking-tight sm:text-[1.7rem]">
              {t('dashboard.welcomeNamed', { name: user?.name ?? '' })}
            </p>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">
              {t('dashboard.heroInReview', { count: review })}{' '}
              {todos.length ? (
                <span className="font-semibold text-white">{t('dashboard.heroTodo', { count: todos.length })}</span>
              ) : (
                t('dashboard.heroAllClear')
              )}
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

      {/* Where the cases are */}
      <VetPipeline cases={cases} />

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

      {/* What needs the vet: one picture tile per patient */}
      <section aria-labelledby="vet-todo-title" className="vm-fade-up">
        <div className="mb-2 flex items-center justify-between gap-2 px-1">
          <h2 id="vet-todo-title" className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
            {t('dashboard.todoTitle')}
            {todos.length ? (
              <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{todos.length}</span>
            ) : null}
          </h2>
          {todos.length > 4 ? (
            <LocalizedLink to="/vakalar" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
              {t('dashboard.viewAll')}
            </LocalizedLink>
          ) : null}
        </div>
        {todos.length === 0 ? (
          <Card className="flex items-center gap-3 px-5 py-4 text-sm text-emerald-800">
            <CheckCircle2 className="h-5 w-5" aria-hidden /> {t('dashboard.todoEmpty')}
          </Card>
        ) : (
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {todos.slice(0, 4).map(({ kind, c }) => {
              const meta = TODO_META[kind]
              return (
                <li key={c.id} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => nav(kind === 'report' ? `/raporlar/${c.id}` : `/vakalar/${c.id}`)}
                    className="group flex h-full w-full flex-col items-center gap-2 rounded-2xl border border-slate-200/80 bg-surface-elevated px-3 pb-4 pt-5 text-center shadow-soft transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
                  >
                    <span className="relative">
                      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-slate-50 to-slate-100">
                        <SpeciesIcon3D species={c.patient.species} size={48} />
                      </span>
                      <span className={`absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full ring-2 ring-white ${meta.tone}`}>
                        {meta.icon}
                      </span>
                    </span>
                    <span className="mt-1 block w-full truncate text-sm font-semibold text-slate-900">{c.patient.name}</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${meta.tone}`}>{t(meta.short)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Two simple pictures: cases over time, and which animals */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 [&>*]:min-w-0">
        <div className="lg:col-span-2">
          <CaseFlowChart cases={cases} />
        </div>
        <SpeciesMixCard cases={cases} />
      </div>

      {/* Latest cases */}
      <Card>
        <CardHeader
          title={t('dashboard.recentCasesTitle')}
          subtitle={t('dashboard.recentCasesHint')}
          action={
            <LocalizedLink to="/vakalar" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
              {t('dashboard.viewAll')}
            </LocalizedLink>
          }
        />
        {recent.length === 0 ? (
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
