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
  /** Files state different species (e.g. some dog, some cat): a mixed-up study. */
  mixedSpecies: boolean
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
    .filter(Boolean)
}

/** True when the tag carries no real name (empty, `^^`, ANONYMOUS, digits only…). */
export function isAnonymousName(raw: string | undefined): boolean {
  if (!raw) return true
  const norm = normalizeName(raw.replace(/\^/g, ' '))
  if (!norm) return true
  if (/^[0-9 ]+$/.test(norm)) return true
  return norm.split(' ').every((t) => ANON.test(t))
}

/** A subset comparison permits an omitted surname, never just a shared surname. */
function containsAll(container: string[], wanted: string[]): boolean {
  return wanted.every((part) => container.includes(part))
}

function nameParts(raw: string): { all: string[]; animal: string[] | null } {
  // PN may carry alphabetic=ideographic=phonetic representations. Compare the alphabetic one.
  const alphabetic = raw.split('=')[0] ?? ''
  const components = alphabetic.split('^')
  // VetMind accepts the common veterinary Owner^Animal convention. An absent animal
  // component is not evidence that a matching owner identifies the same animal.
  const animal = components.length > 1 ? tokens(components.slice(1).join(' ')) : null
  return { all: tokens(alphabetic), animal }
}

/**
 * Advisory name comparison, not proof of patient identity. Preserve Owner^Animal structure:
 * YILMAZ^FINDIK and YILMAZ^PAMUK must not match because their owner is the same.
 * Plain names can omit a surname, but must contain the complete available animal name.
 */
export function namesMatch(formName: string, dicomName: string): boolean {
  const a = nameParts(formName)
  const b = nameParts(dicomName)
  if (!a.all.length || !b.all.length) return false
  if (a.animal !== null && b.animal !== null) {
    return a.animal.length > 0 && b.animal.length > 0 &&
      containsAll(a.animal, b.animal) && containsAll(b.animal, a.animal)
  }
  const structured = a.animal !== null ? a : b.animal !== null ? b : null
  if (structured) {
    const plain = structured === a ? b : a
    return Boolean(structured.animal?.length) &&
      containsAll(plain.all, structured.animal!) && containsAll(structured.all, plain.all)
  }
  return containsAll(a.all, b.all) || containsAll(b.all, a.all)
}

export function speciesFromDicom(raw: string | undefined): 'Köpek' | 'Kedi' | null {
  if (!raw) return null
  const s = normalizeName(raw)
  if (/\b(canis|canine|canin|dog|kopek|k9)\b/.test(s)) return 'Köpek'
  if (/\b(felis|feline|felin|cat|kedi)\b/.test(s)) return 'Kedi'
  return null
}

export function checkPatientMatch(form: { name: string; species: Species }, frames: FrameLike[]): PatientCheck {
  const names = new Set<string>()
  const species = new Set<'Köpek' | 'Kedi'>()
  for (const f of frames) {
    if (!isAnonymousName(f.patientName)) {
      names.add(f.patientName!)
    }
    const sp = speciesFromDicom(f.patientSpecies)
    if (sp) species.add(sp)
  }
  const rawNames = [...names]
  // Do not let a short alias bridge two incompatible full names. Check every distinct
  // pair rather than greedily merging with the first matching display name.
  const multiplePatients = rawNames.some((name, i) =>
    rawNames.slice(i + 1).some((other) => !namesMatch(name, other)),
  )
  const displayNames = rawNames.filter((name, i) =>
    !rawNames.slice(0, i).some((other) => normalizeName(name) === normalizeName(other)),
  )
  const dicomNames = displayNames.map((n) => n.replace(/\^+/g, ' ').trim())
  const formName = form.name.trim()
  const nameMismatch = Boolean(formName) && dicomNames.length > 0 && !rawNames.some((n) => namesMatch(formName, n))
  const dicomSpecies = species.size === 1 ? [...species][0]! : null
  const speciesMismatch =
    dicomSpecies !== null && (form.species === 'Köpek' || form.species === 'Kedi') && form.species !== dicomSpecies
  return {
    dicomNames,
    nameMismatch,
    multiplePatients,
    dicomSpecies,
    speciesMismatch,
    mixedSpecies: species.size > 1,
  }
}

export function hasPatientWarning(check: PatientCheck): boolean {
  return check.nameMismatch || check.multiplePatients || check.speciesMismatch || check.mixedSpecies
}
