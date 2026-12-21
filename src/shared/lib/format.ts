import { translate } from '../../i18n'
import type { Locale } from '../../i18n/types'

/** A clock time followed by a zone: "T11:08:26.45Z", "T11:08:26+00:00". */
const ZONED_TIME = /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/

/** A server timestamp (with a zone) is shown in the viewer's local time; a bare date or local stamp as it is. */
export function fmtDate(iso?: string, locale: Locale = 'tr'): string {
  if (!iso) return '—'
  if (ZONED_TIME.test(iso) && !Number.isNaN(Date.parse(iso))) return fmtDateTimeLocal(iso, locale)
  const normalized = iso.includes('T') ? iso.replace('T', ' ') : iso
  const [d, time] = normalized.split(' ')
  const [y, m, day] = d.split('-').map(Number)
  if (!y || !m || !day) return iso
  const clock = time ? time.slice(0, 5) : ''
  const month = translate(locale, `format.month${m}`)
  return `${day} ${month} ${y}${clock ? ` · ${clock}` : ''}`
}

/** ISO timestamp (UTC or with offset) shown in the viewer's local time: "23 Kas 2026 · 15:04". */
export function fmtDateTimeLocal(iso?: string | null, locale: Locale = 'tr'): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return fmtDate(iso, locale)
  const p = (x: number) => String(x).padStart(2, '0')
  return fmtDate(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`, locale)
}

export function nowStamp() {
  const n = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())} ${p(n.getHours())}:${p(n.getMinutes())}`
}

export function today() {
  return nowStamp().split(' ')[0]
}
