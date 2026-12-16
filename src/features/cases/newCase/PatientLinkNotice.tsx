import type { BackendPatient, Patient } from '../../../shared/types'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { speciesLabel } from '../../../shared/lib/patientLabels'
import { fromBackendSpecies } from '../../../shared/lib/patientLib'

/** Resolve the mismatch before a case can be attached to the selected patient's history. */
export function PatientLinkNotice({ patient, record, saving, saveFailed, onRestore, onNewPatient, onUpdate }: {
  patient: Patient
  record: BackendPatient
  saving: boolean
  saveFailed: boolean
  onRestore: () => void
  onNewPatient: () => void
  onUpdate: () => void
}) {
  const { t } = useLocale()
  return (
    <div role="alert" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" data-testid="patient-link-conflict">
      <p className="font-semibold">{t('patients.identityConflict.title')}</p>
      <p className="mt-1">{t('patients.identityConflict.explanation')}</p>
      <dl className="my-3 grid gap-2 sm:grid-cols-2">
        <div><dt className="font-medium">{t('patients.identityConflict.registered')}</dt>
          <dd>{record.name} · {speciesLabel(fromBackendSpecies(record.species), t)}</dd></div>
        <div><dt className="font-medium">{t('patients.identityConflict.form')}</dt>
          <dd>{patient.name.trim() || '—'} · {speciesLabel(patient.species, t)}</dd></div>
      </dl>
      <p className="mb-3 text-xs">{t('patients.identityConflict.updateHint')}</p>
      {saveFailed && <p className="mb-3 font-medium text-rose-800">{t('patients.identityConflict.saveFailed')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-lg border border-amber-300 bg-white px-3 py-2 disabled:opacity-50" disabled={saving} onClick={onRestore}>
          {t('patients.identityConflict.restore')}
        </button>
        <button type="button" className="rounded-lg border border-amber-300 bg-white px-3 py-2 disabled:opacity-50" disabled={saving} onClick={onNewPatient}>
          {t('patients.identityConflict.newPatient')}
        </button>
        <button type="button" className="rounded-lg bg-navy-900 px-3 py-2 text-white disabled:opacity-50" disabled={saving || !patient.name.trim()} onClick={onUpdate}>
          {t(saving ? 'patients.identityConflict.saving' : 'patients.identityConflict.update')}
        </button>
      </div>
    </div>
  )
}
