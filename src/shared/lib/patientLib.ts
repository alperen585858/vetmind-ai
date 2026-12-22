import type { BackendPatient, BackendPriorStudy, BackendSpecies, Patient, Species } from '../types'

const TR_FOLD: Record<string, string> = { ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' }

/** Case- and accent-insensitive key, same rule as the backend ("Paşa" == "pasa"). */
export function foldName(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/[ıİşŞğĞüÜöÖçÇ]/g, (ch) => TR_FOLD[ch] ?? ch)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
}

export function fromBackendSpecies(species: BackendSpecies): Species {
  if (species === 'canine') return 'Köpek'
  if (species === 'feline') return 'Kedi'
  return 'Diğer'
}

/** Wizard form values taken over from a chosen patient record (other fields kept). */
export function patientFormFromRecord(current: Patient, record: BackendPatient): Patient {
  const sex = record.sex === 'Dişi' || record.sex === 'Erkek' ? record.sex : current.sex
  return {
    ...current,
    name: record.name,
    species: fromBackendSpecies(record.species),
    breed: record.breed ?? '',
    sex,
  }
}

/** Existing patients whose name (and species, when given) match what the vet typed. */
export function namesakes(records: BackendPatient[], name: string, species?: BackendSpecies): BackendPatient[] {
  const key = foldName(name)
  if (key.length < 2) return []
  return records.filter((p) => foldName(p.name) === key && (!species || p.species === species))
}

/** Parse a complete DICOM DA tag. Date.UTC silently normalizes invalid calendar days. */
export function parseDicomStudyDate(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{8}$/.test(raw)) return null
  const year = Number(raw.slice(0, 4))
  const month = Number(raw.slice(4, 6))
  const day = Number(raw.slice(6, 8))
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null
  // setUTCFullYear also handles years 0001–0099 without Date.UTC's 1900 offset.
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null
}

/** Valid DICOM StudyDate, otherwise the case's creation date (same fallback as backend sorting). */
export function studyDate(study: Pick<BackendPriorStudy, 'study_date' | 'created_at'>): Date {
  return parseDicomStudyDate(study.study_date) ?? new Date(study.created_at)
}

/** Study dates describe calendar days; hours in the fallback creation timestamp are not a new day. */
export function studyDayRelation(study: Date, reference: Date): 'earlier' | 'same' | 'later' {
  const day = (date: Date) => Math.floor(date.getTime() / 86_400_000)
  const difference = day(study) - day(reference)
  return difference < 0 ? 'earlier' : difference > 0 ? 'later' : 'same'
}

/** Whole months between two dates (never negative), for "3 months earlier" labels. */
export function monthsBetween(earlier: Date, later: Date): number {
  let months = (later.getUTCFullYear() - earlier.getUTCFullYear()) * 12 + (later.getUTCMonth() - earlier.getUTCMonth())
  if (later.getUTCDate() < earlier.getUTCDate()) months -= 1
  return Math.max(0, months)
}

/** Relative age of a prior study: { unit, value } for i18n ("2 hafta önce", "3 ay önce"). */
export function relativeAge(earlier: Date, later: Date): { unit: 'day' | 'week' | 'month' | 'year'; value: number } {
  const days = Math.max(0, Math.floor(later.getTime() / 86_400_000) - Math.floor(earlier.getTime() / 86_400_000))
  if (days < 14) return { unit: 'day', value: days }
  const months = monthsBetween(earlier, later)
  if (months < 1) return { unit: 'week', value: Math.floor(days / 7) }
  if (months < 24) return { unit: 'month', value: months }
  return { unit: 'year', value: Math.floor(months / 12) }
}

/** Report text without finding citations ("… artışı [F4], …" → "… artışı, …") for previews and finished reports. */
export function stripCitations(text: string): string {
  return text
    .replace(/\s*\[\s*[FSP]\d+(?:\s*[,;]\s*[FSP]\d+)*\s*\]/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .trim()
}
