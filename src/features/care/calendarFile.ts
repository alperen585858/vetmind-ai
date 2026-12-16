/** One all-day calendar entry (RFC 5545) that any calendar app opens. */
export interface CalendarEntry {
  uid: string
  /** YYYY-MM-DD */
  date: string
  title: string
  description?: string
}

const escapeText = (v: string) =>
  v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n')

/** Lines are at most 75 bytes; a longer one goes on in a line that starts with a space. */
function fold(line: string): string {
  const enc = new TextEncoder()
  const out: string[] = []
  let current = ''
  for (const ch of line) {
    if (enc.encode(current + ch).length > 75) {
      out.push(current)
      current = ' '
    }
    current += ch
  }
  return [...out, current].join('\r\n')
}

export function calendarFile(e: CalendarEntry, now = new Date()): string {
  const [y, m, d] = e.date.split('-').map(Number)
  const day = (t: number) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//VetMind//Follow-up//TR',
    'BEGIN:VEVENT',
    `UID:${escapeText(e.uid)}`,
    `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
    `DTSTART;VALUE=DATE:${day(Date.UTC(y, m - 1, d))}`,
    `DTEND;VALUE=DATE:${day(Date.UTC(y, m - 1, d + 1))}`,
    `SUMMARY:${escapeText(e.title)}`,
    ...(e.description ? [`DESCRIPTION:${escapeText(e.description)}`] : []),
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n')
}

export function downloadCalendarFile(e: CalendarEntry, fileName: string): void {
  const url = URL.createObjectURL(new Blob([calendarFile(e)], { type: 'text/calendar;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
