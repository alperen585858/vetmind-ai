import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Pixels from the bottom that still count as "reading the latest message". */
const NEAR_BOTTOM_PX = 80

/**
 * Keeps a chat log at its newest message only while the reader is there (or wrote the new
 * message). A reader scrolled up to older messages keeps their place, and `newBelow` turns on
 * so the page can offer a "new messages" button (#307). Opening another thread starts at the end.
 */
export function useFollowLog(
  ref: RefObject<HTMLElement | null>,
  { threadId, size, lastIsMine }: { threadId: string | undefined; size: number; lastIsMine: boolean },
) {
  const atBottom = useRef(true)
  const [newBelow, setNewBelow] = useState(false)

  const scrollToEnd = useCallback(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
    atBottom.current = true
    setNewBelow(false)
  }, [ref])

  const onLogScroll = useCallback(() => {
    const el = ref.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
    if (atBottom.current) setNewBelow(false)
  }, [ref])

  useEffect(() => {
    scrollToEnd()
  }, [threadId, scrollToEnd])

  useEffect(() => {
    if (atBottom.current || lastIsMine) scrollToEnd()
    else setNewBelow(true)
  }, [size, lastIsMine, scrollToEnd])

  return { newBelow, scrollToEnd, onLogScroll }
}
