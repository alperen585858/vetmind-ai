import { useEffect, useState } from 'react'
import { ChevronDown, Link2, Loader2 } from 'lucide-react'
import {
  applyPatientBackfill,
  previewPatientBackfill,
  type PatientBackfill,
  type PatientBackfillGroup,
} from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { speciesLabel } from '../../shared/lib/patientLabels'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import type { BackendSpecies } from '../../shared/types'
import { fromBackendSpecies } from '../../shared/lib/patientLib'

/** Anything for the manager to see: records to create or groups left for a person. */
export function backfillWorthShowing(b: PatientBackfill | null): boolean {
  return Boolean(b && (b.patients > 0 || b.ambiguous.length > 0 || b.existing.length > 0))
}

function GroupList({ groups, detail }: { groups: PatientBackfillGroup[]; detail: (g: PatientBackfillGroup) => string }) {
  const { t } = useLocale()
  return (
    <ul className="mt-1 space-y-0.5">
      {groups.slice(0, 12).map((g, i) => (
        <li key={`${g.name}-${g.species}-${i}`} className="text-xs text-slate-600">
          <span className="font-medium text-slate-800">{g.name}</span> ·{' '}
          {speciesLabel(fromBackendSpecies(g.species as BackendSpecies), t)} · {detail(g)}
        </li>
      ))}
      {groups.length > 12 ? (
        <li className="text-xs text-slate-400">{t('patients.backfill.more', { n: groups.length - 12 })}</li>
      ) : null}
    </ul>
  )
}

/**
 * Patients page (clinic owner): old cases sent before patient records existed can be
 * grouped into records in one step. Unclear groups are never guessed; they stay for a person.
 */
export function PatientBackfillCard({ onApplied }: { onApplied: () => void }) {
  const { t } = useLocale()
  const { role, pushToast } = useApp()
  const allowed = role === 'clinic_owner'
  const [data, setData] = useState<PatientBackfill | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    void previewPatientBackfill()
      .then((d) => {
        if (!cancelled) setData(d)
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
    return () => {
      cancelled = true
    }
  }, [allowed])

  if (!allowed || !data || !backfillWorthShowing(data)) return null

  const apply = async () => {
    setBusy(true)
    try {
      const done = await applyPatientBackfill()
      pushToast({ tone: 'success', title: t('patients.backfill.done', { patients: done.patients, cases: done.cases }) })
      setConfirming(false)
      setData(await previewPatientBackfill().catch(() => null))
      onApplied()
    } catch (err) {
      pushToast({ tone: 'error', title: t('patients.backfill.failed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  const leftForPerson = data.ambiguous.length + data.existing.length
  return (
    <section className="rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-teal-100">
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700 ring-1 ring-teal-100">
          <Link2 className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-navy-900">{t('patients.backfill.title')}</p>
          <p className="mt-0.5 text-sm text-slate-600">
            {data.patients > 0
              ? t('patients.backfill.summary', { cases: data.cases, patients: data.patients })
              : t('patients.backfill.nothingAuto')}
            {leftForPerson ? ` ${t('patients.backfill.leftSummary', { n: leftForPerson })}` : ''}
          </p>
        </div>
        {data.patients > 0 && !confirming ? (
          <Button size="sm" onClick={() => setConfirming(true)}>
            {t('patients.backfill.create')}
          </Button>
        ) : null}
      </div>

      {confirming ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-teal-50/60 px-3 py-2.5 ring-1 ring-teal-100">
          <p className="min-w-0 flex-1 text-sm text-slate-700">
            {t('patients.backfill.confirm', { patients: data.patients, cases: data.cases })}
          </p>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            icon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : undefined}
            onClick={() => void apply()}
          >
            {t('patients.backfill.confirmButton')}
          </Button>
        </div>
      ) : null}

      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
      >
        <ChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} aria-hidden />
        {t('patients.backfill.details')}
      </button>
      {open ? (
        <div className="mt-2 space-y-3 border-t border-slate-100 pt-2">
          {data.planned.length ? (
            <div>
              <p className="text-xs font-semibold text-slate-700">{t('patients.backfill.plannedTitle')}</p>
              <GroupList groups={data.planned} detail={(g) => t('patients.backfill.cases', { n: g.cases })} />
            </div>
          ) : null}
          {data.ambiguous.length ? (
            <div>
              <p className="text-xs font-semibold text-slate-700">{t('patients.backfill.ambiguousTitle')}</p>
              <p className="text-xs text-slate-500">{t('patients.backfill.ambiguousHint')}</p>
              <GroupList
                groups={data.ambiguous}
                detail={(g) =>
                  [g.breeds.join(', '), (g.owners ?? 0) > 1 ? t('patients.backfill.owners', { n: g.owners ?? 0 }) : '']
                    .filter(Boolean)
                    .join(' · ')
                }
              />
            </div>
          ) : null}
          {data.existing.length ? (
            <div>
              <p className="text-xs font-semibold text-slate-700">{t('patients.backfill.existingTitle')}</p>
              <p className="text-xs text-slate-500">{t('patients.backfill.existingHint')}</p>
              <GroupList groups={data.existing} detail={(g) => t('patients.backfill.cases', { n: g.cases })} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
