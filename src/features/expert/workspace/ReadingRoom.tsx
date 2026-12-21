import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocale } from '../../../shared/shell/LocaleContext'

const SPLIT_KEY = 'vm.readingRoom.split2'
const MIN_SPLIT = 40
const MAX_SPLIT = 78

/** True while the media query matches (re-renders on change). */
export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  const [matches, setMatches] = useState(get)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(query)
    const on = () => setMatches(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return matches
}

function readSplit(): number {
  try {
    const v = Number(window.localStorage.getItem(SPLIT_KEY))
    if (v >= MIN_SPLIT && v <= MAX_SPLIT) return v
  } catch {
    /* private mode */
  }
  return 67
}

export type RoomTab = {
  id: string
  label: string
  /** Small count or dot next to the label. */
  badge?: ReactNode
  /** Amber dot: something here needs the radiologist. */
  attention?: boolean
  content: ReactNode
}

/**
 * Reading room: image on the left, everything else in tabs on the right, both filling the
 * screen so nothing scrolls away. The divider can be dragged; its place is remembered.
 */
export function ReadingRoom({
  viewer,
  tabs,
  active,
  onTab,
  panelTop,
}: {
  viewer: ReactNode
  tabs: RoomTab[]
  active: string
  onTab: (id: string) => void
  /** Shown above the tabs (the short to-do line). */
  panelTop?: ReactNode
}) {
  const { t } = useLocale()
  const roomRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>(640)
  const [split, setSplit] = useState(readSplit)
  const [dragging, setDragging] = useState(false)

  const measure = useCallback(() => {
    const el = roomRef.current
    if (!el) return
    const top = el.getBoundingClientRect().top + window.scrollY
    setHeight(Math.max(520, Math.floor(window.innerHeight - top)))
  }, [])

  // While reading, the app's menu and top bar step aside (index.css); the back arrow leaves.
  useLayoutEffect(() => {
    document.documentElement.dataset.room = 'on'
    return () => {
      delete document.documentElement.dataset.room
    }
  }, [])

  useLayoutEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_KEY, String(split))
    } catch {
      /* private mode */
    }
  }, [split])

  const onDrag = (clientX: number) => {
    const r = roomRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    const pct = ((clientX - r.left) / r.width) * 100
    setSplit(Math.round(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, pct))))
  }

  const current = tabs.find((t) => t.id === active) ?? tabs[0]

  return (
    <div
      ref={roomRef}
      className={`flex gap-0 ${dragging ? 'select-none' : ''}`}
      style={{ height }}
    >
      <div className="min-w-0" style={{ width: `${split}%` }}>
        {viewer}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={MIN_SPLIT}
        aria-valuemax={MAX_SPLIT}
        aria-valuenow={split}
        tabIndex={0}
        title={t('viewer.dragWidth')}
        onPointerDown={(e) => {
          setDragging(true)
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (dragging) onDrag(e.clientX)
        }}
        onPointerUp={() => setDragging(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setSplit((s) => Math.max(MIN_SPLIT, s - 2))
          if (e.key === 'ArrowRight') setSplit((s) => Math.min(MAX_SPLIT, s + 2))
        }}
        className="group flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-slate-100 focus-visible:outline-none"
      >
        <span
          className={`h-14 w-1 rounded-full transition ${
            dragging ? 'bg-teal-500' : 'bg-slate-300 group-hover:bg-teal-400 group-focus-visible:bg-teal-500'
          }`}
        />
      </div>

      <div className="vm-room-panel flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {panelTop ? <div className="border-b border-slate-100 px-4 py-2.5">{panelTop}</div> : null}
        <div role="tablist" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-slate-100 px-2 pt-2 [scrollbar-width:none]">
          {tabs.map((tab) => {
            const on = tab.id === current?.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onTab(tab.id)}
                className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-lg px-2 py-2.5 text-sm font-medium transition ${
                  on ? 'text-navy-900' : 'text-slate-500 hover:bg-slate-50 hover:text-navy-900'
                }`}
              >
                {tab.label}
                {tab.badge != null && tab.badge !== false ? (
                  <span className="rounded-full bg-slate-100 px-1.5 text-xs font-semibold text-slate-600">{tab.badge}</span>
                ) : null}
                {tab.attention ? <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden /> : null}
                {on ? <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-teal-600" aria-hidden /> : null}
              </button>
            )
          })}
        </div>
        <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto px-4 py-4" key={current?.id}>
          <div className="vm-tab-enter">{current?.content}</div>
        </div>
      </div>
    </div>
  )
}
