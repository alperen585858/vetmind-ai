import { useEffect, useState } from 'react'
import { fetchWarningChecks } from '../api/reports'

// One request per page load: every warning card on the page shares the answer.
let cached: Promise<Set<string>> | null = null

/** Checks an admin demoted to minor warnings; empty until loaded or when the backend is away. */
export function useMinorChecks(): Set<string> {
  const [minor, setMinor] = useState<Set<string>>(new Set())
  useEffect(() => {
    let live = true
    cached ??= fetchWarningChecks()
      .then((r) => new Set(r.minor))
      .catch(() => {
        cached = null // try again on the next card
        return new Set<string>()
      })
    void cached.then((s) => live && setMinor(s))
    return () => {
      live = false
    }
  }, [])
  return minor
}

/** After an admin changes the list: the next card loads it again. */
export function forgetMinorChecks(): void {
  cached = null
}
