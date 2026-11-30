/** Days without a sign-in after which the staff list flags an account as inactive. */
export const INACTIVE_DAYS = 30

export type LastSeen = { text: string; inactive: boolean } | null

/**
 * "2 saat önce" / "3 days ago" for a last sign-in time, and whether it is old enough to flag.
 * Returns null when the person has never signed in.
 */
export function lastSeen(iso: string | null | undefined, intlLocale: string, now = Date.now()): LastSeen {
  const at = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(at)) return null
  const diffSec = Math.round((at - now) / 1000)
  const rtf = new Intl.RelativeTimeFormat(intlLocale, { numeric: 'auto' })
  const abs = Math.abs(diffSec)
  let text: string
  if (abs < 60) text = rtf.format(0, 'second')
  else if (abs < 3600) text = rtf.format(Math.round(diffSec / 60), 'minute')
  else if (abs < 86_400) text = rtf.format(Math.round(diffSec / 3600), 'hour')
  else if (abs < 30 * 86_400) text = rtf.format(Math.round(diffSec / 86_400), 'day')
  else if (abs < 365 * 86_400) text = rtf.format(Math.round(diffSec / (30 * 86_400)), 'month')
  else text = rtf.format(Math.round(diffSec / (365 * 86_400)), 'year')
  return { text, inactive: now - at >= INACTIVE_DAYS * 86_400_000 }
}
