/**
 * Patient details written inside the picked DICOM files, used to fill the new-case form.
 * Only what every file that states a value agrees on is used, anonymised names are ignored,
 * and a field the vet has typed or chosen is never replaced.
 */
import type { Patient } from '../types'
import { isAnonymousName, speciesFromDicom } from './dicomPatientCheck'

type HeaderLike = {
  patientName?: string
  patientSpecies?: string
  patientSex?: string
  patientAge?: string
  patientWeight?: string
  patientNeutered?: string
  patientBreed?: string
  responsiblePerson?: string
}

export type DicomPatientField = 'name' | 'ownerName' | 'species' | 'breed' | 'sex' | 'neutered' | 'age' | 'weight'
export type DicomPatient = Partial<Pick<Patient, DicomPatientField>>

/** Fields in the order they are shown on the form. */
export const DICOM_PATIENT_FIELDS: DicomPatientField[] = ['name', 'species', 'breed', 'sex', 'neutered', 'age', 'weight', 'ownerName']

/**
 * "FINDIK" → "Findik": each word capitalised. DICOM text is mostly ASCII (Turkish letters
 * transliterated), so no Turkish casing: "BRITISH" must not become "Brıtısh". The vet corrects.
 */
function titleCase(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((w) => {
      const lower = w.toLowerCase()
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(' ')
}

/** PN value → animal and owner. Veterinary files commonly use Owner^Animal. */
export function splitPersonName(raw: string): { animal: string; owner: string } {
  const alphabetic = raw.split('=')[0] ?? ''
  const parts = alphabetic.split('^').map((p) => p.trim())
  const rest = parts.slice(1).filter(Boolean).join(' ')
  if (rest) return { animal: titleCase(rest), owner: parts[0] ? titleCase(parts[0]) : '' }
  return { animal: titleCase(parts[0] ?? ''), owner: '' }
}

/** A person's PN (Family^Given^Middle) as one readable name: "Given Middle Family". */
export function personFullName(raw: string): string {
  const parts = (raw.split('=')[0] ?? '').split('^').map((p) => p.trim())
  return titleCase([...parts.slice(1), parts[0] ?? ''].filter(Boolean).join(' '))
}

/** Patient's Age (AS: nnnD/W/M/Y) in years, one decimal; null when unreadable or zero. */
export function ageInYears(raw: string | undefined): number | null {
  const m = /^(\d{1,3})\s*([DWMY])$/i.exec((raw ?? '').trim())
  if (!m) return null
  const n = Number(m[1])
  const perYear = { D: 365, W: 52, M: 12, Y: 1 }[m[2]!.toUpperCase() as 'D' | 'W' | 'M' | 'Y']
  const years = Math.round((n / perYear) * 10) / 10
  return years > 0 && years < 40 ? years : null
}

/** Patient's Weight in kg; null when unreadable or not a plausible animal weight. */
export function weightKg(raw: string | undefined): number | null {
  const n = Number((raw ?? '').trim())
  return Number.isFinite(n) && n > 0 && n < 150 ? Math.round(n * 10) / 10 : null
}

function sexOf(raw: string | undefined): Patient['sex'] | null {
  const v = (raw ?? '').trim().toUpperCase()
  return v === 'M' ? 'Erkek' : v === 'F' ? 'Dişi' : null
}

function neuteredOf(raw: string | undefined): boolean | null {
  const v = (raw ?? '').trim().toUpperCase()
  return v === 'ALTERED' ? true : v === 'UNALTERED' ? false : null
}

/** The one value all stating files agree on, or undefined (none, or they disagree). */
function agreed<T>(values: (T | null | undefined)[], key: (v: T) => string = String): T | undefined {
  const found = values.filter((v): v is T => v !== null && v !== undefined && v !== '')
  if (!found.length) return undefined
  const first = key(found[0]!)
  return found.every((v) => key(v) === first) ? found[0] : undefined
}

export function patientFromDicom(headers: HeaderLike[]): DicomPatient {
  const people = headers.map((h) => (isAnonymousName(h.patientName) ? null : splitPersonName(h.patientName!)))
  const owners = headers.map((h) => (isAnonymousName(h.responsiblePerson) ? null : personFullName(h.responsiblePerson!)))
  const lower = (s: string) => s.toLowerCase()
  const out: DicomPatient = {}
  const name = agreed(people.map((p) => p?.animal || null), lower)
  if (name) out.name = name
  const owner = agreed(owners, lower) ?? agreed(people.map((p) => p?.owner || null), lower)
  if (owner) out.ownerName = owner
  const species = agreed(headers.map((h) => speciesFromDicom(h.patientSpecies)))
  if (species) out.species = species
  const breed = agreed(headers.map((h) => (h.patientBreed?.trim() ? titleCase(h.patientBreed) : null)), lower)
  if (breed) out.breed = breed
  const sex = agreed(headers.map((h) => sexOf(h.patientSex)))
  if (sex) out.sex = sex
  const neutered = agreed(headers.map((h) => neuteredOf(h.patientNeutered)))
  if (neutered !== undefined) out.neutered = neutered
  const age = agreed(headers.map((h) => ageInYears(h.patientAge)))
  if (age !== undefined) out.age = age
  const weight = agreed(headers.map((h) => weightKg(h.patientWeight)))
  if (weight !== undefined) out.weight = weight
  return out
}

function isBlank(v: Patient[DicomPatientField]): boolean {
  return v === '' || v === null || v === 0
}

/**
 * Bring the form in line with what the complete set of files says. A field is filled when the
 * vet has not touched it and it is empty; species, which always has a value, only while
 * `speciesOpen`. A value this function put in earlier (`previous`) is taken back when the files
 * no longer agree on it (more files of another animal were added) and the vet has not touched
 * it since. Returns the same patient object when nothing changes.
 */
export function fillPatientFromDicom(
  patient: Patient,
  found: DicomPatient,
  opts: { touched: ReadonlySet<keyof Patient>; speciesOpen: boolean; previous?: DicomPatient; empty: Patient; retractOnly?: boolean },
): { patient: Patient; filled: DicomPatient; retracted: DicomPatientField[] } {
  const previous = opts.previous ?? {}
  const filled: DicomPatient = {}
  const retracted: DicomPatientField[] = []
  let next = patient
  for (const field of DICOM_PATIENT_FIELDS) {
    if (opts.touched.has(field)) continue
    const value = found[field]
    const before = previous[field]
    const ours = before !== undefined && patient[field] === before
    if (ours && value !== before) {
      // The files no longer say this: put back what the field held before the fill.
      const replacement = opts.retractOnly ? undefined : value
      next = { ...next, [field]: replacement !== undefined ? replacement : opts.empty[field] }
      if (replacement !== undefined) filled[field] = replacement as never
      else retracted.push(field)
      continue
    }
    if (ours) {
      filled[field] = before as never
      continue
    }
    if (value === undefined || opts.retractOnly) continue
    const open = field === 'species' ? opts.speciesOpen : isBlank(patient[field])
    if (!open || patient[field] === value) continue
    next = { ...next, [field]: value }
    filled[field] = value as never
  }
  return { patient: next, filled, retracted }
}
