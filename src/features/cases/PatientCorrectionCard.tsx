import { useState } from 'react'
import { PencilLine } from 'lucide-react'
import { updateCasePatientInfo } from '../../shared/api/cases'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { neuteredLabel, sexLabel, speciesLabel } from '../../shared/lib/patientLabels'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import type { VetCase } from '../../shared/types'
import { Field, Pills } from './newCase/fields'
import { canChangeSpecies, correctionPatch, correctionReady, type CorrectionForm } from './lib/patientCorrection'

const formOf = (c: VetCase): CorrectionForm => ({
  name: c.patient.name,
  species: c.patient.species,
  breed: c.patient.breed,
  sex: c.patient.sex,
  neutered: c.patient.neutered,
  age: c.patient.age,
  weight: c.patient.weight,
  complaint: c.clinical.complaint,
  history: c.clinical.history,
  medications: c.clinical.medications,
})

const NEUTERED = ['Kısırlaştırılmış', 'Kısırlaştırılmamış'] as const

/**
 * The referring vet corrects a typo or adds a missed detail after sending the case, until the
 * specialist decides. Every change is recorded on the case (field names only).
 */
export function PatientCorrectionCard({ c, caseKey }: { c: VetCase; caseKey: string }) {
  const { t } = useLocale()
  const { pushToast, hydrateBackendCase } = useApp()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<CorrectionForm>(() => formOf(c))
  const saved = formOf(c)
  const speciesOpen = canChangeSpecies(c.status, { hasDraft: Boolean(c.backendDraft), hasJob: Boolean(c.backendJobId) })
  const set = <K extends keyof CorrectionForm>(k: K, v: CorrectionForm[K]) => setDraft((d) => ({ ...d, [k]: v }))

  if (!open) {
    return (
      <div className="px-5 pb-4">
        <button
          type="button"
          onClick={() => {
            setDraft(formOf(c))
            setOpen(true)
          }}
          className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-teal-400 hover:text-teal-700"
        >
          <PencilLine className="h-3.5 w-3.5" aria-hidden />
          {t('patientCorrection.open')}
        </button>
      </div>
    )
  }

  const save = async () => {
    setBusy(true)
    try {
      await updateCasePatientInfo(caseKey, correctionPatch(saved, draft))
      await hydrateBackendCase(caseKey)
      pushToast({ tone: 'success', title: t('patientCorrection.saved') })
      setOpen(false)
    } catch (e) {
      pushToast({ tone: 'error', title: t('patientCorrection.failed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="space-y-4 border-t border-slate-100 px-5 py-4"
      aria-label={t('patientCorrection.title')}
      onSubmit={(e) => {
        e.preventDefault()
        if (correctionReady(saved, draft) && !busy) void save()
      }}
    >
      <p className="text-xs text-slate-500">{t('patientCorrection.hint')}</p>
      {c.patientId ? <p className="text-xs text-amber-700">{t('patientCorrection.linkedPatient')}</p> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`${t('newCase.patientName')} *`}>
          <input className="input" value={draft.name} onChange={(e) => set('name', e.target.value)} disabled={busy} />
        </Field>
        <Field label={t('newCase.species')}>
          {speciesOpen ? (
            <Pills options={['Köpek', 'Kedi', 'Diğer'] as const} value={draft.species} onChange={(v) => set('species', v)} label={(v) => speciesLabel(v, t)} />
          ) : (
            <span className="block py-1.5 text-sm text-slate-700">
              {speciesLabel(draft.species, t)}
              <span className="mt-0.5 block text-xs text-slate-500">{t('patientCorrection.speciesFixed')}</span>
            </span>
          )}
        </Field>
        <Field label={t('newCase.breed')}>
          <input className="input" value={draft.breed} onChange={(e) => set('breed', e.target.value)} disabled={busy} />
        </Field>
        <Field label={t('newCase.sex')}>
          <Pills options={['Erkek', 'Dişi'] as const} value={draft.sex} onChange={(v) => set('sex', v)} label={(v) => sexLabel(v, t)} />
        </Field>
        <Field label={t('newCase.neutered')}>
          <Pills
            options={NEUTERED}
            value={draft.neutered == null ? '' : draft.neutered ? NEUTERED[0] : NEUTERED[1]}
            onChange={(v) => set('neutered', v === NEUTERED[0])}
            label={(v) => neuteredLabel(v === NEUTERED[0], t)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('newCase.ageYears')}>
            <input type="number" min={0} step="0.1" className="input" value={draft.age || ''} onChange={(e) => set('age', Number(e.target.value))} disabled={busy} />
          </Field>
          <Field label={t('newCase.weightKg')}>
            <input type="number" min={0} step="0.1" className="input" value={draft.weight || ''} onChange={(e) => set('weight', Number(e.target.value))} disabled={busy} />
          </Field>
        </div>
      </div>
      <Field label={t('cases.detail.rowComplaint')}>
        <textarea className="input min-h-[64px]" value={draft.complaint} onChange={(e) => set('complaint', e.target.value)} disabled={busy} />
      </Field>
      <Field label={t('cases.detail.rowHistory')}>
        <textarea className="input min-h-[88px]" value={draft.history} onChange={(e) => set('history', e.target.value)} disabled={busy} />
      </Field>
      <Field label={t('cases.detail.rowMedications')}>
        <textarea className="input min-h-[48px]" value={draft.medications} onChange={(e) => set('medications', e.target.value)} disabled={busy} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={busy || !correctionReady(saved, draft)}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
