import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, KeyRound, Save, UserMinus } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { clinicStaffResetLink, updateClinicStaff } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import { fmtDate } from '../../shared/lib/format'
import { currentLeave, localDay } from '../../shared/lib/leave'
import { reviewerInitials } from '../../shared/lib/reviewer'
import type { BackendManagedUser } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Modal } from '../../shared/ui/Modal'
import { StatusBadge } from '../../shared/ui/StatusBadge'
import type { StaffRole } from './ClinicStaffForm'

/** Settings → Team management: one member's details, edit, reset link and recent cases. */
export function StaffProfileModal({
  user,
  onClose,
  onSaved,
  onRemove,
}: {
  user: BackendManagedUser | null
  onClose: () => void
  onSaved: (u: BackendManagedUser) => void
  onRemove: (u: BackendManagedUser) => void
}) {
  const { cases, pushToast } = useApp()
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const [name, setName] = useState('')
  const [role, setRole] = useState<StaffRole>('vet')
  const [away, setAway] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<{ url: string; minutes: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)

  useEffect(() => {
    setName(user?.display_name || '')
    setRole(user?.role === 'expert' ? 'expert' : 'vet')
    setAway(currentLeave(user?.away_until) ?? '')
    setError(null)
    setLink(null)
    setCopied(false)
  }, [user])

  const recent = useMemo(() => {
    if (!user) return []
    const email = user.email.toLowerCase()
    return cases
      .filter((c) =>
        user.role === 'expert'
          ? c.assignedReviewerId?.toLowerCase() === email
          : c.submittedBy?.toLowerCase() === email,
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5)
  }, [cases, user])

  if (!user) return null
  const leave = currentLeave(user.away_until)
  const leaveChanged = role === 'expert' && away !== (leave ?? '')
  const dirty = name.trim() !== (user.display_name || '') || role !== user.role || leaveChanged

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const saved = await updateClinicStaff(user.email, {
        ...(name.trim() !== (user.display_name || '') ? { display_name: name.trim() } : {}),
        ...(role !== user.role ? { role } : {}),
        ...(leaveChanged ? { away_until: away || null } : {}),
      })
      pushToast({ tone: 'success', title: t('team.profileSaved', { name: saved.display_name || saved.email }) })
      onSaved(saved)
    } catch (err) {
      setError(presentApiError(err, t).message)
    } finally {
      setSaving(false)
    }
  }

  const makeLink = async () => {
    setLinkBusy(true)
    setError(null)
    try {
      const res = await clinicStaffResetLink(user.email)
      setLink({ url: res.link, minutes: Math.round(res.expires_in / 60) })
      setCopied(false)
    } catch (err) {
      setError(presentApiError(err, t).message)
    } finally {
      setLinkBusy(false)
    }
  }

  const copy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const displayName = user.display_name || user.email
  return (
    <Modal open onClose={onClose} title={t('team.profileTitle')}>
      <div className="space-y-5">
        <div className="flex items-center gap-4">
          <span
            className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-lg font-bold ring-1 ${
              user.role === 'expert' ? 'bg-teal-50 text-teal-700 ring-teal-100' : 'bg-sky-50 text-sky-700 ring-sky-100'
            }`}
          >
            {reviewerInitials(displayName)}
          </span>
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-semibold text-navy-900">{displayName}</p>
            <p className="truncate text-sm text-slate-500">{user.email}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {user.must_change_password ? (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                  {t('team.pendingFirstLogin')}
                </span>
              ) : null}
              <span className="rounded-full bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200">
                {user.last_login_at ? t('team.lastLogin', { date: fmtDate(user.last_login_at, locale) }) : t('team.neverLoggedIn')}
              </span>
            </div>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium text-slate-700">
            {t('team.fieldName')}
            <input className="input mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </label>
          <label className="text-sm font-medium text-slate-700">
            {t('team.fieldRole')}
            <select className="input mt-1" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
              <option value="vet">{t('team.roleVet')}</option>
              <option value="expert">{t('team.roleRadiologist')}</option>
            </select>
          </label>
          {role === 'expert' ? (
            <label className="text-sm font-medium text-slate-700 sm:col-span-2">
              {t('team.away')}
              <input type="date" className="input mt-1" min={localDay()} value={away} onChange={(e) => setAway(e.target.value)} />
              <span className="mt-1 block text-xs font-normal text-slate-500">{t('team.awayHint')}</span>
            </label>
          ) : null}
        </div>
        <div className="flex justify-end">
          <Button size="sm" icon={<Save className="h-4 w-4" />} onClick={() => void save()} disabled={!dirty || saving || name.trim().length < 2}>
            {saving ? t('common.loading') : t('common.save')}
          </Button>
        </div>

        <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
          <p className="flex items-center gap-2 text-sm font-semibold text-navy-900">
            <KeyRound className="h-4 w-4 text-teal-600" aria-hidden />
            {t('team.resetTitle')}
          </p>
          <p className="mt-1 text-xs text-slate-500">{t('team.resetHint')}</p>
          {link ? (
            <div className="mt-3 flex items-center gap-2">
              <input className="input flex-1 font-mono text-xs" value={link.url} readOnly onFocus={(e) => e.target.select()} />
              <Button size="sm" variant="secondary" icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} onClick={() => void copy()}>
                {copied ? t('team.copied') : t('team.copy')}
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => void makeLink()} disabled={linkBusy}>
              {linkBusy ? t('common.loading') : t('team.resetCreate')}
            </Button>
          )}
          {link ? <p className="mt-1.5 text-[11px] text-slate-500">{t('team.resetExpires', { minutes: link.minutes })}</p> : null}
        </div>

        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {user.role === 'expert' ? t('team.profileCasesExpert') : t('team.profileCasesVet')}
          </p>
          {recent.length ? (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl ring-1 ring-slate-100">
              {recent.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onClose()
                      nav(`/vakalar/${c.id}`)
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm transition hover:bg-slate-50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-slate-900">{c.patient.name}</span>
                      <span className="block text-[11px] text-slate-500">{fmtDate(c.createdAt, locale)}</span>
                    </span>
                    <StatusBadge status={c.status} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-400">{t('team.profileNoCases')}</p>
          )}
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </p>
        ) : null}

        <div className="flex justify-between border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={() => onRemove(user)}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-rose-600 ring-1 ring-inset ring-rose-200 transition hover:bg-rose-50"
          >
            <UserMinus className="h-3.5 w-3.5" aria-hidden />
            {t('team.remove')}
          </button>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {t('team.close')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
