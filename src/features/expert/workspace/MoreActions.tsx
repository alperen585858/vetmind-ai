import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'

export type MoreAction = { label: string; icon: ReactNode; onSelect: () => void; danger?: boolean }

/** Actions needed now and then (send back, reject), one click behind the approval. */
export function MoreActions({ actions, dark }: { actions: MoreAction[]; dark: boolean }) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      root.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={root} className="relative">
      <Button variant={dark ? 'onDark' : 'secondary'} size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t('wsSections.moreActions')}
        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </Button>
      {open ? (
        <div className="absolute right-0 top-full z-40 mt-1 w-52 rounded-xl bg-white p-1.5 shadow-xl ring-1 ring-slate-200">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium ${
                a.danger ? 'text-rose-700 hover:bg-rose-50' : 'text-navy-900 hover:bg-slate-50'
              }`}
              onClick={() => {
                setOpen(false)
                a.onSelect()
              }}
            >
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
