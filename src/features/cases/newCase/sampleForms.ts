import type { Locale } from '../../../i18n/types'
import { SAMPLE_FORM } from '../../../shared/demo/clinic'
import { NORMAL_NEURO } from '../../../shared/lib/neuroExam'
import type { ClinicalInfo, NeuroExam, Patient } from '../../../shared/types'

/** Test fixtures behind the sample-fill buttons (issue #95); the free texts follow the language (#44). */
export type SampleKind = 'document' | 'brain' | 'cervical' | 'brainCt' | 'thorax'

type SampleText = Pick<ClinicalInfo, 'complaint' | 'history' | 'medications'>

const TEXT_TR: Record<SampleKind, SampleText> = {
  document: SAMPLE_FORM.clinical,
  brain: { complaint: 'Nöbet şüphesi.', history: 'Akut başlangıçlı nöbet öyküsü.', medications: 'Yok' },
  cervical: { complaint: 'Boyun ağrısı şüphesi.', history: 'Boyun ağrısı ve hareket kısıtlılığı öyküsü.', medications: 'Yok' },
  brainCt: { complaint: 'Beyin BT şüphesi.', history: 'Beyin BT değerlendirmesi için örnek kayıt.', medications: 'Yok' },
  thorax: { complaint: 'Toraks radyografi şüphesi.', history: 'Toraks radyografi değerlendirmesi için örnek kayıt.', medications: 'Yok' },
}

const TEXT_EN: Record<SampleKind, SampleText> = {
  document: {
    complaint: 'Hind limb weakness since yesterday evening, pain when the back is touched, unsteady when walking',
    history: 'No similar complaint before. Vaccinations are up to date. Reported to have started after jumping from a height in the park.',
    medications: 'Meloxicam 0.1 mg/kg/day (for 1 day)',
  },
  brain: { complaint: 'Suspected seizures.', history: 'History of seizures with acute onset.', medications: 'None' },
  cervical: { complaint: 'Suspected neck pain.', history: 'History of neck pain and restricted movement.', medications: 'None' },
  brainCt: { complaint: 'Suspected case for brain CT.', history: 'Sample record for a brain CT assessment.', medications: 'None' },
  thorax: { complaint: 'Suspected case for thoracic radiography.', history: 'Sample record for a thoracic radiography assessment.', medications: 'None' },
}

const BRAIN: { patient: Patient; neuro: NeuroExam } = {
  patient: { name: 'Pax', species: 'Köpek', breed: 'Golden Retriever', sex: 'Erkek', neutered: true, age: 7, weight: 32, ownerName: 'Mehmet Yılmaz', ownerPhone: '0555 000 00 01' },
  neuro: { ...NORMAL_NEURO, cranialNervesStatus: 'Bulgu var', cranialNerves: ['Nistagmus'] },
}

const CERVICAL: { patient: Patient; neuro: NeuroExam } = {
  patient: { name: 'Mila', species: 'Köpek', breed: 'Fransız Bulldog', sex: 'Dişi', neutered: true, age: 4, weight: 11, ownerName: 'Mehmet Yılmaz', ownerPhone: '0555 000 00 01' },
  neuro: { ...NORMAL_NEURO, hyperesthesia: 'Servikal' },
}

export function sampleForm(kind: SampleKind, locale: Locale): { patient: Patient; clinical: ClinicalInfo; neuro: NeuroExam } {
  const { patient, neuro } = kind === 'document' ? SAMPLE_FORM : kind === 'cervical' ? CERVICAL : BRAIN
  return {
    patient: locale === 'en' && kind === 'cervical' ? { ...patient, breed: 'French Bulldog' } : patient,
    // Onset and course are stored values; the form shows their translated labels.
    clinical: { ...(locale === 'en' ? TEXT_EN : TEXT_TR)[kind], onset: 'Akut', course: 'Progresif' },
    neuro,
  }
}
