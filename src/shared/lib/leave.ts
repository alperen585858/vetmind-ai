/** Today as YYYY-MM-DD on this computer's calendar. */
export function localDay(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

/** The last day of a leave that still lasts; a leave that is over counts as none. */
export function currentLeave(awayUntil: string | null | undefined, today = localDay()): string | null {
  return awayUntil && awayUntil >= today ? awayUntil : null
}
