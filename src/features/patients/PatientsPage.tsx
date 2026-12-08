import { useEffect, useState } from 'react'
import { ChevronRight, Loader2, PawPrint, Search } from 'lucide-react'
import { searchPatients } from '../../shared/api'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { speciesLabel } from '../../shared/lib/patientLabels'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { useLocale } from '../../shared/shell/LocaleContext'
import { EmptyState } from '../../shared/ui/EmptyState'
import { PageHeader } from '../../shared/ui/PageHeader'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import type { BackendPatient } from '../../shared/types'
import { fromBackendSpecies } from './patientLib'
import { PatientBackfillCard } from './PatientBackfillCard'

/**
 * Clinic patient records: find an animal by name, microchip or clinic number and open its
 * history. The backend returns the newest records first (max 50 per search).
 */
export default function PatientsPage() {
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<BackendPatient[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    // Wait for typing to pause; the empty query lists the newest records.
    const timer = window.setTimeout(() => {
      searchPatients(query.trim(), { signal: controller.signal })
        .then((r) => {
          setRows(r)
          setError(null)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          setError(err instanceof Error ? err.message : String(err))
        })
    }, query ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, reload])

  return (
    <div className="vm-fade-up space-y-5">
      <PageHeader title={t('patients.page.title')} subtitle={t('patients.page.subtitle')} />

      <PatientBackfillCard onApplied={() => setReload((n) => n + 1)} />

      <label className="flex items-center gap-2 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-teal-400">
        <Search className="h-4 w-4 text-slate-400" aria-hidden />
        <span className="sr-only">{t('patients.searchLabel')}</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('patients.searchPlaceholder')}
          className="w-full border-0 bg-transparent p-0 text-sm focus:ring-0"
        />
      </label>

      <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        {error ? (
          <p className="p-5 text-sm text-rose-700">{t('patients.page.loadFailed')}</p>
        ) : rows === null ? (
          <p className="flex items-center gap-2 p-5 text-sm text-slate-500" aria-busy="true">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('common.loading')}
          </p>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<PawPrint className="h-6 w-6" />}
            title={query ? t('patients.page.noMatch') : t('patients.page.empty')}
            text={query ? undefined : t('patients.page.emptyHint')}
          />
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((p) => {
              const species = fromBackendSpecies(p.species)
              const ids = [
                p.microchip ? `${t('patients.microchip')}: ${p.microchip}` : '',
                p.clinic_patient_no ? `${t('patients.clinicNo')}: ${p.clinic_patient_no}` : '',
              ].filter(Boolean)
              return (
                <li key={p.patient_id}>
                  <button
                    type="button"
                    onClick={() => nav(`/hastalar/${p.patient_id}`)}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-teal-50/60 focus-visible:bg-teal-50/60 focus-visible:outline-none"
                  >
                    <span
                      aria-hidden
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-sky-50 to-slate-100 ring-1 ring-slate-200"
                    >
                      <SpeciesIcon3D species={species} size={36} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold text-slate-900">{p.name}</span>
                      <span className="block truncate text-xs text-slate-500">
                        {[speciesLabel(species, t), p.breed, ...ids].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="hidden shrink-0 text-xs text-slate-400 sm:block">
                      {t('patients.page.updated', { when: fmtDateTimeLocal(p.updated_at, locale) })}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" aria-hidden />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
