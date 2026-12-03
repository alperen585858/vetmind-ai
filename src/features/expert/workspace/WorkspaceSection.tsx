import { useCallback, useState } from 'react'
import { ChevronDown } from 'lucide-react'

export type SectionId = 'clinical' | 'images' | 'spine' | 'findings' | 'models' | 'report' | 'pdf' | 'figures' | 'history'

const STORAGE_KEY = 'vm.workspace.sections'

function readStored(): Partial<Record<SectionId, boolean>> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Partial<Record<SectionId, boolean>>) : {}
  } catch {
    return {}
  }
}

/** Which workspace sections are open; the radiologist's choice is remembered between cases. */
export function useWorkspaceSections(defaults: Record<SectionId, boolean>) {
  const [open, setOpenState] = useState<Record<SectionId, boolean>>(() => ({ ...defaults, ...readStored() }))
  const setOpen = useCallback((id: SectionId, value: boolean) => {
    setOpenState((prev) => {
      const next = { ...prev, [id]: value }
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        /* private mode: keep it for this visit only */
      }
      return next
    })
  }, [])
  return { open, setOpen }
}

/** A collapsible block of the workspace: one line when closed, its content when open. */
export function WorkspaceSection({
  id,
  icon,
  title,
  badge,
  summary,
  open,
  onToggle,
  actions,
  keepMounted = false,
  children,
}: {
  id: SectionId
  icon: React.ReactNode
  title: string
  /** Small count or state next to the title ("4", "Taslak"). */
  badge?: React.ReactNode
  /** One line shown while the section is closed. */
  summary?: React.ReactNode
  open: boolean
  onToggle: (open: boolean) => void
  /** Buttons on the right of the header (stay clickable without toggling). */
  actions?: React.ReactNode
  /** Keep the content mounted while closed (the viewer keeps its slice and settings). */
  keepMounted?: boolean
  children: React.ReactNode
}) {
  const bodyId = `ws-section-${id}`
  return (
    <section
      id={`section-${id}`}
      className="scroll-mt-40 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <div className="flex items-center gap-2 pr-3">
        <button
          type="button"
          onClick={() => onToggle(!open)}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition hover:bg-slate-50/80"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700">{icon}</span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="font-display text-[15px] font-semibold text-navy-900">{title}</span>
              {badge != null && badge !== false ? (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">{badge}</span>
              ) : null}
            </span>
            {!open && summary ? <span className="mt-0.5 block truncate text-xs text-slate-500">{summary}</span> : null}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
            aria-hidden
          />
        </button>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </div>
      {open || keepMounted ? (
        <div id={bodyId} hidden={!open} className="border-t border-slate-100 px-4 pb-4 pt-3">
          {children}
        </div>
      ) : null}
    </section>
  )
}
