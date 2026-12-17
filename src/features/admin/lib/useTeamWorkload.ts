import { useCallback, useEffect, useState } from 'react'
import { fetchTeamWorkload, type TeamWorkload } from '../../../shared/api/cases'

/** The clinic team's workload from the server (#368); null until loaded and after a failure. */
export function useTeamWorkload(perPerson = 4) {
  const [team, setTeam] = useState<TeamWorkload | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    fetchTeamWorkload(perPerson, c.signal)
      .then(setTeam)
      .catch(() => {
        if (!c.signal.aborted) setTeam(null)
      })
    return () => c.abort()
  }, [perPerson, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { team, reload }
}
