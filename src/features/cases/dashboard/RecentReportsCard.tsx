import { ChevronRight, FileText } from 'lucide-react'
import { useMemo } from 'react'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import { fmtDate } from '../../../shared/lib/format'
import { approverDisplay } from '../../../shared/lib/reviewer'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { VetCase } from '../../../shared/types'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { latestReports } from './vetDashboardStats'

/** Vet dashboard: the newest approved reports; unshared ones are marked "new". */
export function RecentReportsCard({ cases }: { cases: VetCase[] }) {
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const reports = useMemo(() => latestReports(cases), [cases])

  return (
    <Card className="flex flex-col">
      <CardHeader
        title={t('dashboard.recentReportsTitle')}
        subtitle={t('dashboard.recentReportsHint')}
        action={
          <LocalizedLink to="/vakalar?durum=onaylandi" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
            {t('dashboard.viewAll')}
          </LocalizedLink>
        }
      />
      {reports.length === 0 ? (
        <p className="flex items-center gap-2 px-4 pb-5 text-sm text-slate-500">
          <FileText className="h-4 w-4" aria-hidden /> {t('dashboard.recentReportsEmpty')}
        </p>
      ) : (
        <ul className="space-y-1.5 px-3 pb-3">
          {reports.map((c) => {
            const fresh = !c.reportDeliveredAt
            const by = approverDisplay(c, c.approvedBy || c.assignedReviewerId)
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => nav(`/raporlar/${c.id}`)}
                  className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-teal-300 hover:bg-teal-50/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-sky-50 to-slate-100 ring-1 ring-slate-200" aria-hidden>
                    <SpeciesIcon3D species={c.patient.species} size={28} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-slate-900">{c.patient.name}</span>
                      {fresh ? (
                        <span className="shrink-0 rounded-full bg-teal-600 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-white">
                          {t('dashboard.reportNew')}
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {[fmtDate(c.reportAvailableAt ?? c.approvedAt ?? c.createdAt, locale), by].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
