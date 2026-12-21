import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { AlertOctagon, CalendarClock, FilePlus2, FileText, History, Loader2, PawPrint, PenLine } from 'lucide-react'
import { ApiError, getPatientStudies, updatePatient } from '../../shared/api'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { caseStatusFromLifecycle } from '../../shared/lib/caseMapper'
import { modalityLabel, regionLabel } from '../../shared/lib/displayClean'
import { speciesLabel } from '../../shared/lib/patientLabels'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'
import { caseOpenPath } from '../../shared/ui/CaseTable'
import { EmptyState } from '../../shared/ui/EmptyState'
import { PageHeader } from '../../shared/ui/PageHeader'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { StatusBadge } from '../../shared/ui/StatusBadge'
import type { BackendPatient, BackendPatientStudies } from '../../shared/types'
import { fromBackendSpecies, parseDicomStudyDate, stripCitations, studyDate } from '../../shared/lib/patientLib'

type Form = { name: string; breed: string; sex: string; birth_date: string; microchip: string; clinic_patient_no: string }

function formFrom(p: BackendPatient): Form {
  return {
    name: p.name,
    breed: p.breed ?? '',
    sex: p.sex ?? '',
    birth_date: p.birth_date ?? '',
    microchip: p.microchip ?? '',
    clinic_patient_no: p.clinic_patient_no ?? '',
  }
}

/** Whole years since ``birth`` (YYYY-MM-DD), or null. */
export function ageYears(birth: string | null | undefined, now = new Date()): number | null {
  if (!birth || !/^\d{4}-\d{2}-\d{2}$/.test(birth) || !parseDicomStudyDate(birth.replace(/-/g, ''))) return null
  const [y, m, d] = birth.split('-').map(Number)
  let age = now.getFullYear() - y
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1
  return age >= 0 ? age : null
}

/** One animal: its record (editable by the vet) and every study, newest first. */
export default function PatientDetailPage() {
  const { id = '' } = useParams()
  // The form, studies and outstanding requests belong to exactly one patient.
  return <PatientDetailRecord key={id} id={id} />
}

function PatientDetailRecord({ id }: { id: string }) {
  const { t, locale } = useLocale()
  const { role, pushToast } = useApp()
  const nav = useLocalizedNavigate()
  const [data, setData] = useState<BackendPatientStudies | null>(null)
  // 'missing': the record is gone (404); 'unreachable': any other failure, worth a retry (#281).
  const [failed, setFailed] = useState<false | 'missing' | 'unreachable'>(false)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<Form | null>(null)
  const [saving, setSaving] = useState(false)
  const canEdit = role === 'vet'

  const current = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  const savePending = useRef(false)
  const load = useCallback(() => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    setFailed(false)
    setData(null)
    setEditing(false)
    setForm(null)
    void getPatientStudies(id, { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) setData(next)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setFailed(err instanceof ApiError && err.status === 404 ? 'missing' : 'unreachable')
      })
  }, [id])

  useEffect(() => {
    mounted.current = true
    load()
    return () => {
      mounted.current = false
      current.current?.abort()
    }
  }, [load])

  const save = async () => {
    if (!data || data.patient.patient_id !== id || !form || !form.name.trim() || savePending.current) return
    savePending.current = true
    setSaving(true)
    try {
      const patient = await updatePatient(id, {
        name: form.name.trim(),
        breed: form.breed.trim() || null,
        sex: form.sex.trim() || null,
        birth_date: form.birth_date || null,
        microchip: form.microchip.trim() || null,
        clinic_patient_no: form.clinic_patient_no.trim() || null,
      })
      if (!mounted.current) return
      setData((prev) => prev?.patient.patient_id === id ? { ...prev, patient } : prev)
      setEditing(false)
      pushToast({ tone: 'success', title: t('patients.page.saved') })
    } catch (err) {
      if (mounted.current) pushToast({ tone: 'error', title: t('patients.page.saveFailed'), body: toastErrorBody(err, t) })
    } finally {
      savePending.current = false
      if (mounted.current) setSaving(false)
    }
  }

  if (failed) {
    return (
      <Card>
        <EmptyState
          icon={<PawPrint className="h-6 w-6" />}
          title={failed === 'missing' ? t('patients.page.notFound') : t('patients.page.detailLoadFailed')}
          action={
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {failed === 'unreachable' && (
                <Button size="sm" onClick={load}>
                  {t('common.retry')}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => nav('/hastalar')}>
                {t('patients.page.back')}
              </Button>
            </div>
          }
        />
      </Card>
    )
  }
  if (!data) {
    return (
      <p className="flex items-center gap-2 p-5 text-sm text-slate-500" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('common.loading')}
      </p>
    )
  }

  const p = data.patient
  const species = fromBackendSpecies(p.species)
  const age = ageYears(p.birth_date)
  const dateFmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'tr-TR', { dateStyle: 'medium', timeZone: 'UTC' })
  const studies = [...data.studies].sort((a, b) => studyDate(b).getTime() - studyDate(a).getTime())
  const facts: [string, string][] = [
    [t('patients.page.species'), [speciesLabel(species, t), p.breed].filter(Boolean).join(' · ')],
    [t('patients.page.sex'), p.sex || t('common.dash')],
    [t('patients.page.age'), age != null ? t('patients.page.ageYears', { n: age }) : t('common.dash')],
    [t('patients.microchip'), p.microchip || t('common.dash')],
    [t('patients.clinicNo'), p.clinic_patient_no || t('common.dash')],
  ]
  const field = 'mt-1 block w-full rounded-lg border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400'

  return (
    <div className="vm-fade-up space-y-5">
      <PageHeader
        crumbs={[{ label: t('patients.page.title'), to: '/hastalar' }, { label: p.name }]}
        title={
          <span className="flex items-center gap-3">
            <SpeciesIcon3D species={species} size={40} />
            {p.name}
          </span>
        }
        subtitle={t('patients.page.studyCount', { n: studies.length })}
        actions={
          role === 'vet' ? (
            <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav(`/vakalar/yeni?hasta=${encodeURIComponent(p.patient_id)}`)}>
              {t('patients.page.newStudy')}
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader
            title={t('patients.page.record')}
            icon={<PawPrint className="h-5 w-5" />}
            action={
              canEdit && !editing ? (
                <button
                  type="button"
                  onClick={() => {
                    setForm(formFrom(p))
                    setEditing(true)
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50"
                >
                  <PenLine className="h-3.5 w-3.5" aria-hidden /> {t('common.edit')}
                </button>
              ) : undefined
            }
          />
          <div className="p-5">
            {editing && form ? (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save()
                }}
              >
                {(
                  [
                    ['name', t('patients.page.name'), 'text', 120],
                    ['breed', t('patients.page.breed'), 'text', 80],
                    ['sex', t('patients.page.sex'), 'text', 40],
                    ['birth_date', t('patients.page.birthDate'), 'date', 10],
                    ['microchip', t('patients.microchip'), 'text', 40],
                    ['clinic_patient_no', t('patients.clinicNo'), 'text', 40],
                  ] as const
                ).map(([key, label, type, max]) => (
                  <label key={key} className="block text-xs font-medium text-slate-600">
                    {label}
                    <input
                      type={type}
                      value={form[key]}
                      maxLength={max}
                      max={key === 'birth_date' ? new Date().toISOString().slice(0, 10) : undefined}
                      required={key === 'name'}
                      onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                      className={field}
                    />
                  </label>
                ))}
                <div className="flex justify-end gap-2 pt-1">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(false)} disabled={saving}>
                    {t('common.cancel')}
                  </Button>
                  <Button type="submit" size="sm" disabled={saving || !form.name.trim()}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                    {t('common.save')}
                  </Button>
                </div>
              </form>
            ) : (
              <dl className="space-y-2.5 text-sm">
                {facts.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="text-right font-medium text-slate-800">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title={t('patients.page.studies')} icon={<History className="h-5 w-5" />} />
          <div className="p-5">
            {studies.length === 0 ? (
              <p className="text-sm text-slate-500">{t('patients.page.noStudies')}</p>
            ) : (
              <ol className="relative space-y-3 border-l border-slate-200 pl-5">
                {studies.map((s) => {
                  const status = caseStatusFromLifecycle(s.status)
                  return (
                    <li key={s.case_id} className="relative">
                      <span aria-hidden className="absolute -left-[1.62rem] top-3 h-2.5 w-2.5 rounded-full bg-teal-500 ring-4 ring-white" />
                      <button
                        type="button"
                        onClick={() => nav(caseOpenPath({ id: s.case_id, status }))}
                        className="w-full rounded-xl px-3 py-2.5 text-left ring-1 ring-slate-100 transition hover:bg-teal-50/60 hover:ring-teal-100"
                      >
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">{dateFmt.format(studyDate(s))}</span>
                          <span className="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-800 ring-1 ring-sky-200">
                            {modalityLabel(t, s.modality)}
                          </span>
                          <span className="text-sm text-slate-700">{regionLabel(t, s.anatomical_region)}</span>
                          <span className="ml-auto">
                            <StatusBadge status={status} />
                          </span>
                        </span>
                        {s.critical_note || s.follow_up_due ? (
                          <span className="mt-1.5 flex flex-wrap gap-1.5">
                            {s.critical_note ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${
                                  s.critical_open ? 'bg-rose-50 text-rose-800 ring-rose-200' : 'bg-slate-50 text-slate-600 ring-slate-200'
                                }`}
                              >
                                <AlertOctagon className="h-3.5 w-3.5" aria-hidden />
                                {s.critical_open ? t('patients.page.criticalOpen') : t('patients.page.critical')}
                              </span>
                            ) : null}
                            {s.follow_up_due ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-800 ring-1 ring-teal-200">
                                <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                                {t('patients.page.followUpDue', { date: dateFmt.format(new Date(`${s.follow_up_due}T00:00:00Z`)) })}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                        {s.impression_excerpt ? (
                          <span className="mt-1.5 flex items-start gap-1.5 text-xs leading-relaxed text-slate-600">
                            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                            <span className="line-clamp-2">{stripCitations(s.impression_excerpt)}</span>
                          </span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        </Card>
      </div>
    </div>
  )
}
