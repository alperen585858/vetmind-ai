import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { countQuestions } from '../api/questions'

const readers = new Set<() => void>()

/** Something was asked, answered or read on the page: the menu counts again. */
export function refreshQuestionCount() {
  readers.forEach((read) => read())
}

/** Questions waiting for the user plus answers they have not seen. Read on every page change. */
export function useQuestionCount(enabled: boolean): number {
  const { pathname } = useLocation()
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let c = new AbortController()
    const read = () => {
      c.abort()
      c = new AbortController()
      const { signal } = c
      countQuestions(signal)
        .then((r) => {
          if (!signal.aborted) setCount(r.for_me + r.new_answers)
        })
        .catch(() => {
          // Keep the last count; the questions page shows its own error.
        })
    }
    read()
    readers.add(read)
    return () => {
      readers.delete(read)
      c.abort()
    }
  }, [enabled, pathname])
  return enabled ? count : 0
}
