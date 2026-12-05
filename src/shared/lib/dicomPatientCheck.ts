/**
 * Gentle "is this the right animal?" check: compare the patient entered on the form with the
 * Patient's Name / Species Description inside the picked DICOM files. Advisory only — it never
 * blocks the upload, and anonymised or empty tags are ignored.
 */
import type { Species } from '../types'

type FrameLike = { patientName?: string; patientSpecies?: string }

export type PatientCheck = {
  /** Distinct, readable patient names found in the files (raw, `^` shown as space). */
  dicomNames: string[]
  /** Files name a patient, and none of those names matches the form. */
  nameMismatch: boolean
  /** Files belong to more than one patient. */
  multiplePatients: boolean
  /** Species the files point to, when every file that states one agrees. */
  dicomSpecies: 'Köpek' | 'Kedi' | null
  speciesMismatch: boolean
}

const ANON = /^(anon(ymi[sz]ed|ymous)?|unknown|none|n\/?a|x+|test|patient|hasta|isimsiz|bilinmiyor)$/

/** Lower-case, Turkish-aware, diacritics stripped, letters/digits only. */
export function normalizeName(raw: string): string {
  return raw
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokens(raw: string): string[] {
  return normalizeName(raw.replace(/\^/g, ' '))
    .split(' ')
    .filter((t) => t.length >= 2)
}

/** True when the tag carries no real name (empty, `^^`, ANONYMOUS, digits only…). */
export function isAnonymousName(raw: string | undefined): boolean {
  if (!raw) return true
  const norm = normalizeName(raw.replace(/\^/g, ' '))
  if (!norm) return true
  if (/^[0-9 ]+$/.test(norm)) return true
  return norm.split(' ').every((t) => ANON.test(t))
}

/**
 * Veterinary DICOM stores `Owner^Animal`, so a match on any word is enough:
 * "Fındık" matches "YILMAZ^FINDIK", "Fındık Yılmaz" matches "Findik".
 */
export function namesMatch(formName: string, dicomName: string): boolean {
  const a = tokens(formName)
  const b = new Set(tokens(dicomName))
  if (!a.length || !b.size) return true
  return a.some((t) => b.has(t))
}

export function speciesFromDicom(raw: string | undefined): 'Köpek' | 'Kedi' | null {
  if (!raw) return null
  const s = normalizeName(raw)
  if (/\b(canis|canine|canin|dog|kopek|k9)\b/.test(s)) return 'Köpek'
  if (/\b(felis|feline|felin|cat|kedi)\b/.test(s)) return 'Kedi'
  return null
}

export function checkPatientMatch(form: { name: string; species: Species }, frames: FrameLike[]): PatientCheck {
  // Names sharing a word are the same animal ("YILMAZ^FINDIK" and "FINDIK").
  const dicomNames: string[] = []
  const species = new Set<'Köpek' | 'Kedi'>()
  for (const f of frames) {
    if (!isAnonymousName(f.patientName)) {
      const shown = f.patientName!.replace(/\^+/g, ' ').trim()
      if (!dicomNames.some((n) => namesMatch(n, shown))) dicomNames.push(shown)
    }
    const sp = speciesFromDicom(f.patientSpecies)
    if (sp) species.add(sp)
  }
  const formName = form.name.trim()
  const nameMismatch = Boolean(formName) && dicomNames.length > 0 && !dicomNames.some((n) => namesMatch(formName, n))
  const dicomSpecies = species.size === 1 ? [...species][0]! : null
  const speciesMismatch =
    dicomSpecies !== null && (form.species === 'Köpek' || form.species === 'Kedi') && form.species !== dicomSpecies
  return {
    dicomNames,
    nameMismatch,
    multiplePatients: dicomNames.length > 1,
    dicomSpecies,
    speciesMismatch,
  }
}

export function hasPatientWarning(check: PatientCheck): boolean {
  return check.nameMismatch || check.multiplePatients || check.speciesMismatch
}
