import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject, type ReactNode } from 'react'
import { useLocalizedNavigate } from '../hooks/useLocalizedNavigate'
import { Check, ChevronDown, Menu, RefreshCcw, Search } from 'lucide-react'
import { useApp } from './AppContext'
import { useLocale } from './LocaleContext'
import { DEMO_PASSWORD, demoEmailForRole, setBackendTokens } from '../auth/session'
import { backendLogin, isMfaChallenge } from '../api'
import { USERS } from '../demo/users'
import type { Role } from '../types'
import { LanguageSwitcher } from './LanguageSwitcher'

// Loaded on first use, so the entry bundle stays within its budget.
const CommandPalette = lazy(() => import('./CommandPalette'))
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

export const ROLE_BADGE: Record<Role, string> = {
  vet: 'bg-teal-50 text-teal-700 ring-teal-200',
  expert: 'bg-violet-50 text-violet-700 ring-violet-200',
  clinic_owner: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  admin: 'bg-slate-100 text-slate-700 ring-slate-300',
}

export function Topbar({
  onMenu,
  menuButton,
  menuOpen,
  notificationSlot,
}: {
  menuButton: RefObject<HTMLButtonElement | null>
  menuOpen: boolean
  onMenu: () => void
  notificationSlot?: ReactNode
}) {
  const { role, setRole, user, pushToast, authMode } = useApp()
  const { t } = useLocale()
  const nav = useLocalizedNavigate()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const switchButton = useRef<HTMLButtonElement>(null)
  const listbox = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  const showRoleSwitch = authMode.roleSwitchAllowed
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!role) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearching((v) => !v)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [role])

  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  useEffect(() => {
    if (open) listbox.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
  }, [open])

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      switchButton.current?.focus()
      return
    }
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    const index = options.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    let next: number
    switch (event.key) {
      case 'Home': next = 0; break
      case 'End': next = options.length - 1; break
      case 'ArrowDown': next = (index + 1) % options.length; break
      case 'ArrowUp': next = (index + options.length - 1) % options.length; break
      default: return
    }
    event.preventDefault()
    options[next].focus()
  }

  if (!role || !user) return null

  const roleLabel = (r: Role) => t(`roles.${r}`)

  const switchRole = (r: Role) => {
    setOpen(false)
    switchButton.current?.focus()
    if (r === role) return
    void (async () => {
      try {
        // Rebind JWT before flipping UI role so Layout refresh / APIs never use the prior token.
        const tokenRes = await backendLogin(demoEmailForRole(r), DEMO_PASSWORD)
        // Demo accounts can never turn on 2FA (#107), so a challenge is not expected here.
        if (!isMfaChallenge(tokenRes)) setBackendTokens(tokenRes)
      } catch {
        /* backend down or auth disabled — UI role still switches; demo headers attribute actors */
      }
      setRole(r)
      nav('/')
      pushToast({ tone: 'info', title: t('topbar.roleChanged', { role: roleLabel(r) }), body: USERS[r].name })
    })()
  }

  return (
    <header className="vm-topbar-glass no-print sticky top-0 z-20 flex h-[4.25rem] items-center gap-3 px-4 sm:px-6">
      <button
        type="button"
        ref={menuButton}
        aria-controls="main-sidebar"
        aria-expanded={menuOpen}
        onClick={onMenu}
        aria-label={t('topbar.openMenu')}
        className="min-h-11 min-w-11 rounded-md p-2 text-navy-700 hover:bg-slate-100 lg:hidden"
      >
        <Menu className="h-5 w-5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => setSearching(true)}
        aria-haspopup="dialog"
        aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
        aria-label={t('topbar.search')}
        className="flex min-h-11 min-w-11 items-center gap-2 rounded-lg border border-slate-200 bg-white/70 px-3 text-sm text-slate-500 hover:border-slate-300 hover:text-navy-700 sm:min-w-56"
      >
        <Search className="h-4 w-4 shrink-0" aria-hidden />
        <span className="hidden flex-1 text-left sm:inline">{t('topbar.searchButton')}</span>
        <kbd className="hidden rounded border border-slate-200 px-1.5 text-[11px] sm:inline" aria-hidden>{IS_MAC ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      {searching && (
        <Suspense fallback={null}>
          <CommandPalette onClose={() => setSearching(false)} />
        </Suspense>
      )}
      <div className="ml-auto flex items-center gap-2 sm:gap-4">
        <LanguageSwitcher persistRemote size="sm" />
        {notificationSlot}

        {showRoleSwitch ? (
          <div className="relative" ref={ref} onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
          }}>
            <button
              type="button"
              ref={switchButton}
              aria-label={t('topbar.switchRole')}
              aria-controls={open ? listboxId : undefined}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  setOpen(true)
                }
              }}
              aria-expanded={open}
              aria-haspopup="listbox"
              onClick={() => setOpen((o) => !o)}
              className="vm-role-switch flex items-center gap-2 rounded-lg border border-dashed border-teal-400 bg-teal-50/60 px-2.5 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50"
            >
              <RefreshCcw className="h-3.5 w-3.5" aria-hidden /> <span className="hidden sm:inline">{t('topbar.switchRole')}</span>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </button>
            {open && (
              <div
                role="listbox"
                id={listboxId}
                ref={listbox}
                onKeyDown={onListKey}
                aria-label={t('topbar.roleSelect')}
                className="absolute right-0 mt-2 w-72 animate-fade-up rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"
              >
                <p className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {t('topbar.demoRoleSelect')}
                </p>
                <p className="px-3 pb-2 text-[10px] leading-snug text-slate-500">
                  {t('topbar.demoRoleHint')}
                </p>
                {(Object.keys(USERS) as Role[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={r === role}
                    onClick={() => switchRole(r)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-slate-50 ${r === role ? 'bg-slate-50' : ''}`}
                  >
                    <span className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold ring-1 ring-inset ${ROLE_BADGE[r]}`}>{USERS[r].initials}</span>
                    <span className="flex-1">
                      <span className="block text-sm font-medium text-navy-900">{roleLabel(r)}</span>
                      <span className="block text-xs text-slate-500">{USERS[r].name}</span>
                    </span>
                    {r === role && <Check className="h-4 w-4 text-teal-600" aria-hidden />}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {/* Below 380 px only the initials would show here, and they push the bar off the screen. */}
        <div className="hidden items-center gap-3 border-l border-slate-200 pl-3 min-[380px]:flex sm:pl-4">
          <span className={`flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold ring-1 ring-inset ${ROLE_BADGE[role]}`} aria-hidden>
            {user.initials}
          </span>
          <div className="hidden leading-tight sm:block">
            <p className="text-sm font-semibold text-navy-900">{user.name}</p>
            <span className={`vm-role-text mt-0.5 inline-block rounded-full px-2 py-px text-[10px] font-semibold ring-1 ring-inset ${ROLE_BADGE[role]}`}>{t(`roleTitles.${role}`)}</span>
          </div>
        </div>
      </div>
    </header>
  )
}
