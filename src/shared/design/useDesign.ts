import { useLayoutEffect, useState } from 'react'
import { useApp } from '../shell/AppContext'

/** True for the demo person who tries the new design. */
export function useNewDesign(): boolean {
  return useApp().session?.design === 'new'
}

/**
 * Turns the new design on for the signed-in part of the app and off again on leaving it.
 * Its styles are a file of their own, loaded only here. Returns false until they are ready.
 */
export function useDesignStyles(): boolean {
  const on = useNewDesign()
  const [loaded, setLoaded] = useState(false)
  useLayoutEffect(() => {
    if (!on) return
    let gone = false
    document.documentElement.dataset.design = 'new'
    // A failed download must not lock the person out: the app then keeps its usual look.
    void import('./newDesign.css').catch(() => undefined).finally(() => {
      if (!gone) setLoaded(true)
    })
    return () => {
      gone = true
      delete document.documentElement.dataset.design
    }
  }, [on])
  return !on || loaded
}
