import { NavLink } from 'react-router-dom'
import { useWorklistBadge } from '../hooks/useWorklistBadge'
import { useQuestionCount } from '../hooks/useQuestionCount'
import { useLocalePath, useLocalizedNavigate } from '../hooks/useLocalizedNavigate'
import {
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  LogOut,
  Settings,
  X,
} from 'lucide-react'
import { startTransition, useEffect, useRef, type RefObject } from 'react'
import { useApp } from './AppContext'
import { useLocale } from './LocaleContext'
import { Logo } from '../ui/Logo'
import { usePacsInbox } from '../hooks/usePacsInbox'
import { menuItems } from './menu'

export function Sidebar({
  open,
  onClose,
  menuButton,
  collapsed,
  onToggleCollapsed,
}: {
  open: boolean
  menuButton: RefObject<HTMLButtonElement | null>
  onClose: () => void
  collapsed: boolean
  onToggleCollapsed: () => void
}) {
  const { role, signOut, pushToast } = useApp()
  const { t } = useLocale()
  const nav = useLocalizedNavigate()
  const lp = useLocalePath()
  const queue = useWorklistBadge(role === 'expert')
  const questions = useQuestionCount(role === 'vet' || role === 'expert')
  const pacsCount = usePacsInbox(role === 'vet' || role === 'clinic_owner').items?.length ?? 0
  const ic = 'h-[18px] w-[18px] shrink-0'
  const isClinic = role === 'clinic_owner'
  const isAdmin = role === 'admin'
  const roleLabels: Record<NonNullable<typeof role>, string> = {
    vet: t('roles.vetShort'),
    expert: t('roles.expertShort'),
    clinic_owner: t('roles.clinicShort'),
    admin: t('roles.adminShort'),
  }

  const drawer = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const items = role ? menuItems(role, t, { queue, questions, pacsCount }) : []

  useEffect(() => {
    if (!open) return
    const desktop = window.matchMedia('(min-width: 1024px)')
    const opener = menuButton.current
    const onResize = () => { if (desktop.matches) onClose() }
    desktop.addEventListener('change', onResize)
    closeButton.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
      if (e.key !== 'Tab' || !drawer.current) return
      const controls = [...drawer.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')]
        .filter((element) => element.getClientRects().length > 0)
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      desktop.removeEventListener('change', onResize)
      if (!desktop.matches) opener?.focus()
    }
  }, [open, onClose, menuButton])

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-30 bg-navy-950/40 lg:hidden no-print"
          onClick={onClose}
          aria-hidden
        />
      )}
      <aside
        id="main-sidebar"
        ref={drawer}
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        aria-label={t('nav.menuAria')}
        className={`vm-sidebar no-print fixed inset-y-0 left-0 z-40 flex flex-col overflow-y-auto overscroll-contain bg-navy-950 text-navy-100 transition-[width,transform] duration-200 ease-out lg:translate-x-0 ${
          collapsed ? 'lg:w-[64px]' : 'lg:w-64'
        } w-64 ${open ? 'translate-x-0' : 'invisible -translate-x-full lg:visible'}`}
      >
        <div className={`flex items-start gap-2 pb-4 pt-5 ${collapsed ? 'lg:flex-col lg:items-center lg:px-2' : 'justify-between px-5'}`}>
          <div className={collapsed ? 'lg:flex lg:flex-col lg:items-center' : ''}>
            {collapsed ? (
              <div
                className={`hidden h-9 w-9 items-center justify-center rounded-xl shadow-sm lg:flex ${
                  isClinic
                      ? 'bg-gradient-to-br from-indigo-300 via-indigo-500 to-navy-900'
                      : isAdmin
                        ? 'bg-gradient-to-br from-emerald-300 via-slate-500 to-slate-900'
                        : 'bg-gradient-to-br from-teal-400 to-teal-700'
                }`}
                title="VetMind AI"
              >
                <svg viewBox="0 0 32 32" className="h-3/5 w-3/5" fill="none" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M4 17h6l3-7 5 13 3-6h7" />
                </svg>
              </div>
            ) : null}
            <div className={collapsed ? 'lg:hidden' : ''}>
              <Logo dark accent={isClinic || isAdmin ? 'navy' : 'teal'} />
              <p
                className={`vm-tagline mt-1.5 pl-[46px] text-[11px] ${
                  isClinic || isAdmin ? 'text-slate-400' : 'text-navy-300'
                }`}
              >
                {isClinic ? t('nav.taglineClinic') : isAdmin ? t('nav.taglineAdmin') : t('nav.taglinePartner')}
              </p>
              {role && (
                <span
                  className={`vm-role-pill mt-2 ml-[46px] inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset ${
                    isClinic
                          ? 'bg-indigo-400/15 text-indigo-200 ring-indigo-300/30'
                          : isAdmin
                            ? 'bg-emerald-400/15 text-emerald-200 ring-emerald-300/30'
                            : 'bg-teal-500/15 text-teal-200 ring-teal-400/30'
                  }`}
                >
                  {roleLabels[role]}
                </span>
              )}
            </div>
          </div>
          <div className={`flex items-center gap-1 ${collapsed ? 'lg:mt-2' : ''}`}>
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label={collapsed ? t('nav.expandMenu') : t('nav.collapseMenu')}
              aria-expanded={!collapsed}
              title={collapsed ? t('nav.expandMenu') : t('nav.collapseMenu')}
              className="hidden min-h-9 min-w-9 items-center justify-center rounded-md p-1.5 text-navy-300 hover:bg-navy-800 hover:text-white lg:inline-flex"
            >
              {collapsed ? <ChevronRight className="h-4 w-4" aria-hidden /> : <ChevronLeft className="h-4 w-4" aria-hidden />}
            </button>
            <button
              type="button"
              onClick={onClose}
              ref={closeButton}
              aria-label={t('common.closeMenu')}
              className="rounded p-1 text-navy-300 hover:bg-navy-800 lg:hidden"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
        </div>
        {!collapsed && (
          <p className="vm-role-pill px-5 pb-2 text-[11px] font-semibold uppercase tracking-wider text-navy-400 lg:block">{t('nav.menu')}</p>
        )}
        <nav className={`flex-1 space-y-1 ${collapsed ? 'lg:px-2' : 'px-3'}`} aria-label={t('nav.mainMenuAria')}>
          {items.map((it) => (
            <NavLink
              key={it.to}
              to={lp(it.to)}
              end={it.to === '/' || it.to === '/vakalar'}
              onClick={onClose}
              title={collapsed ? it.label : undefined}
              className={({ isActive }) =>
                `group relative flex items-center rounded-xl text-sm font-semibold tracking-tight transition duration-200 ${
                  collapsed ? 'lg:justify-center lg:px-0 lg:py-2.5' : 'gap-3 px-3 py-2.5'
                } px-3 py-2.5 ${
                  isActive
                    ? isClinic
                          ? 'bg-indigo-500/25 text-white shadow-[inset_3px_0_0_0_#a5b4fc]'
                          : isAdmin
                            ? 'bg-emerald-500/20 text-white shadow-[inset_3px_0_0_0_#34d399]'
                            : 'bg-teal-500/25 text-white ring-1 ring-inset ring-teal-400/50'
                    : 'text-navy-200 hover:bg-navy-800/80 hover:text-white'
                }`
              }
            >
              {it.icon}
              <span className={`flex-1 ${collapsed ? 'lg:hidden' : ''}`}>{it.label}</span>
              {!!it.badge && (
                <span
                  className={`rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white ${
                    collapsed ? 'lg:absolute lg:right-1 lg:top-1 lg:px-1.5 lg:py-0 lg:text-[9px]' : ''
                  }`}
                >
                  {it.badge}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className={`mt-auto space-y-1 border-t border-navy-800 pt-2 ${collapsed ? 'lg:px-2' : 'px-3'} px-3 pb-3`}>
          {role === 'vet' ? (
            // Opens a support conversation (#92); moved here from the dashboard help card.
            <button
              type="button"
              title={collapsed ? t('nav.helpSupport') : undefined}
              onClick={() => {
                onClose()
                nav('/mesajlar?new=support')
              }}
              className={`flex w-full min-h-11 items-center rounded-lg text-sm font-medium text-navy-200 transition hover:bg-navy-800/80 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 ${
                collapsed ? 'lg:justify-center lg:px-0 lg:py-2.5' : 'gap-3 px-3 py-2.5'
              } gap-3 px-3 py-2.5`}
            >
              <HelpCircle className={ic} aria-hidden="true" />
              <span className={collapsed ? 'lg:hidden' : ''}>{t('nav.helpSupport')}</span>
            </button>
          ) : null}
          <NavLink
            to={lp('/ayarlar')}
            onClick={onClose}
            title={collapsed ? t('nav.settings') : undefined}
            className={({ isActive }) =>
              `group relative flex min-h-11 items-center rounded-lg text-sm font-medium transition duration-200 ${
                collapsed ? 'lg:justify-center lg:px-0 lg:py-2.5' : 'gap-3 px-3 py-2.5'
              } gap-3 px-3 py-2.5 ${
                isActive
                  ? isClinic
                        ? 'bg-indigo-500/20 text-white shadow-[inset_3px_0_0_0_#a5b4fc]'
                        : isAdmin
                          ? 'bg-emerald-500/15 text-white shadow-[inset_3px_0_0_0_#34d399]'
                          : 'bg-teal-600/20 text-white ring-1 ring-inset ring-teal-500/40'
                  : 'text-navy-200 hover:bg-navy-800/80 hover:text-white'
              }`
            }
          >
            <Settings className={ic} aria-hidden="true" />
            <span className={collapsed ? 'lg:hidden' : ''}>{t('nav.settings')}</span>
          </NavLink>
          <button
            type="button"
            title={t('nav.logout')}
            onClick={() => {
              onClose()
              // Same transition as the navigation, so the signed-out tree starts on /giris.
              startTransition(() => {
                nav('/giris')
                signOut()
              })
              pushToast({ tone: 'info', title: t('settings.signOut'), body: t('settings.accountHint') })
            }}
            className={`flex w-full min-h-11 items-center rounded-lg text-sm font-medium text-navy-200 transition hover:bg-vet-red hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vet-red ${
              collapsed ? 'lg:justify-center lg:px-0 lg:py-2.5' : 'gap-3 px-3 py-2.5'
            } gap-3 px-3 py-2.5`}
          >
            <LogOut className={ic} aria-hidden="true" />
            <span className={collapsed ? 'lg:hidden' : ''}>{t('nav.logout')}</span>
          </button>
        </div>
      </aside>
    </>
  )
}
