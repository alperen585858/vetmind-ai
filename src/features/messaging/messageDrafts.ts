import { useCallback, useState } from 'react'

/**
 * Half-written replies. The page is built anew on every change of address (Layout's page key), so the
 * text waits here, under the signed-in person and the conversation. In memory only, never in the
 * browser's storage: it may name a patient.
 */
const drafts = new Map<string, string>()
const keyOf = (person: string, threadId: string) => JSON.stringify([person, threadId])

export function useMessageDraft(person: string, threadId: string | undefined): [string, (text: string) => void] {
  const key = person && threadId ? keyOf(person, threadId) : null
  const [, redraw] = useState(0)
  const write = useCallback(
    (text: string) => {
      if (!key) return
      if (text) drafts.set(key, text)
      else drafts.delete(key)
      redraw((n) => n + 1)
    },
    [key],
  )
  return [(key && drafts.get(key)) || '', write]
}
