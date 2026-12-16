import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useLocale } from '../shell/LocaleContext'

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  footer?: ReactNode
}) {
  const { t } = useLocale()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Only run when `open` flips — do NOT depend on `onClose` identity (parent re-renders
  // on every keystroke would re-steal focus from the textarea).
  useEffect(() => {
    if (!open) return
    previouslyFocused.current = document.activeElement as HTMLElement | null
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const t = window.setTimeout(() => {
      const root = panelRef.current
      if (!root) return
      const preferred =
        root.querySelector<HTMLElement>('[data-autofocus], textarea:not([disabled]), input:not([disabled])') ??
        root.querySelector<HTMLElement>(
          'button:not([disabled]), [href], select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
      preferred?.focus()
    }, 0)
    const onKey = (e: KeyboardEvent) => {
      // A question may open on top of another dialog: keys belong to the one in front.
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (dialogs[dialogs.length - 1] !== panelRef.current) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseRef.current()
      }
      if (e.key !== 'Tab' || !panelRef.current) return
      const focusable = [
        ...panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      previouslyFocused.current?.focus?.()
    }
  }, [open])

  if (!open) return null
  // Portal to <body>: rendered inside a page section, positioned siblings with their own
  // stacking context (e.g. viewer/provenance badges) could paint over the dialog.
  // In browser fullscreen only the fullscreen element is shown, so stay in place there.
  const host = typeof document !== 'undefined' ? (document.fullscreenElement ?? document.body) : null
  const dialog = (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-navy-950/40" onClick={() => onCloseRef.current()} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-lg animate-fade-up flex-col rounded-xl bg-white shadow-2xl focus:outline-none"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-4">
          <h3 id={titleId} className="font-semibold text-navy-900">
            {title}
          </h3>
          <button
            type="button"
            onClick={() => onCloseRef.current()}
            aria-label={t('common.close')}
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-5">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-5 py-3">{footer}</div>}
      </div>
    </div>
  )
  return host ? createPortal(dialog, host) : dialog
}
