import { CheckCircle2 } from 'lucide-react'
import { useLocalizedNavigate } from '../../../shared/hooks/useLocalizedNavigate'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { studyLabel } from '../../../shared/lib/displayClean'
import type { VetTodoKind } from '../../../shared/api/cases'
import type { VetCase } from '../../../shared/types'

const ACTION: Record<VetTodoKind, { text: string; button: string; main: boolean }> = {
  failed: { text: 'dashboard.todoFailedText', button: 'dashboard.todoLook', main: true },
  messages: { text: 'dashboard.todoMessagesText', button: 'dashboard.todoRead', main: true },
  report: { text: 'dashboard.todoReportText', button: 'dashboard.todoOpenReport', main: true },
  draft: { text: 'dashboard.todoDraftText', button: 'dashboard.todoContinue', main: false },
}

/** What the vet can do now: one line and one button per case. */
export function TodoList({ todos }: { todos: { kind: VetTodoKind; c: VetCase }[] }) {
  const { t } = useLocale()
  const nav = useLocalizedNavigate()
  if (!todos.length) {
    return (
      <p className="flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-4 text-sm text-emerald-800">
        <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden /> {t('dashboard.todoEmpty')}
      </p>
    )
  }
  return (
    <ul className="divide-y divide-slate-200">
      {todos.map(({ kind, c }) => {
        const a = ACTION[kind]
        const seen = kind === 'report' && Boolean(c.reportViewedAt)
        return (
          <li key={c.id} className="flex items-center gap-3 py-3 sm:gap-4">
            <span className="vm-species flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-slate-100">
              <SpeciesIcon3D species={c.patient.species} size={40} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-base font-semibold text-navy-900">{c.patient.name}</span>
              <span className="block text-sm text-slate-600">
                {[studyLabel(t, c.modality, c.anatomicalRegion), t(seen ? 'dashboard.todoSeenReport' : a.text)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Button
              className="shrink-0"
              variant={a.main && !seen ? 'primary' : 'secondary'}
              aria-label={`${t(a.button)}: ${c.patient.name}`}
              onClick={() => nav(kind === 'report' ? `/raporlar/${c.id}` : `/vakalar/${c.id}`)}
            >
              {t(a.button)}
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
