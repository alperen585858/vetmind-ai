const DAY_MS = 24 * 60 * 60 * 1000
/** A clinic can be closed over a long weekend; after this many days silence is worth a look. */
export const SILENT_AFTER_DAYS = 7

/** Full days since the clinic's PACS was last heard from, or null when there is nothing to point out. */
export function silentDays(lastUsedAt: string | null | undefined, now = Date.now()): number | null {
  const days = lastUsedAt ? Math.floor((now - Date.parse(lastUsedAt)) / DAY_MS) : 0
  return days >= SILENT_AFTER_DAYS ? days : null
}
