import type { CaseDicomFileList } from '../../../shared/api'

type ListedFile = CaseDicomFileList['files'][number]

/** One series of a backend case study: its files' positions in the listing, in slice order. */
export type ListedSeries = {
  key: string
  /** SeriesDescription; null when the file could not be matched to a study series. */
  label: string | null
  positions: number[]
}

export const UNMATCHED_SERIES = 'unmatched'

/**
 * Group a case's DICOM listing by series so the viewer can download one series at a time
 * (a whole study can be hundreds of files). Series keep upload order; files inside a series
 * are ordered by InstanceNumber. Returns null when the backend sent no series info at all
 * (older backend), so the caller can fall back to loading the first files.
 */
export function groupListingBySeries(files: ListedFile[]): ListedSeries[] | null {
  if (!files.some((f) => f.series_instance_uid)) return null
  const groups = new Map<string, ListedSeries>()
  files.forEach((f, position) => {
    const key = f.series_instance_uid || UNMATCHED_SERIES
    let group = groups.get(key)
    if (!group) {
      group = { key, label: f.series_instance_uid ? f.series_description || null : null, positions: [] }
      groups.set(key, group)
    }
    group.positions.push(position)
  })
  for (const group of groups.values()) {
    group.positions.sort((a, b) => {
      const na = files[a]!.instance_number
      const nb = files[b]!.instance_number
      if (na == null || nb == null) return na == null && nb == null ? a - b : na == null ? 1 : -1
      return na - nb || a - b
    })
  }
  // Unmatched files last, so a real series opens first.
  return [...groups.values()].sort((a, b) => Number(a.key === UNMATCHED_SERIES) - Number(b.key === UNMATCHED_SERIES))
}
