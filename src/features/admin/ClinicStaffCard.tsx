import { useCallback, useEffect, useState } from 'react'
import { Clock, Loader2, UserMinus, UserPlus, UsersRound } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { getClinicStats, removeClinicStaff } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import { lastSeen } from '../../shared/lib/lastSeen'
import { reviewerInitials } from '../../shared/lib/reviewer'
import { fmtDate } from '../../shared/lib/format'
import { currentLeave } from '../../shared/lib/leave'
import type { BackendManagedUser } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'
import { ClinicNameCard } from './ClinicNameCard'
import { ClinicStaffForm } from './ClinicStaffForm'
import { StaffProfileModal } from './StaffProfileModal'
import { useConfirm } from '../../shared/ui/useConfirm'

/** Settings → Team management (clinic owner): add or remove the clinic's vets and radiologists. */
export function ClinicStaffCard() {
  const { pushToast } = useApp()
  const { t, intlLocale, locale } = useLocale()
  const [ask, confirmDialog] = useConfirm()
  const [staff, setStaff] = useState<BackendManagedUser[] | null>(null)
  const [clinicName, setClinicName] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [selected, setSelected] = useState<BackendManagedUser | null>(null)

  const load = useCallback(() => {
    void getClinicStats()
      .then((s) => {
        setClinicName(s.clinic_name ?? '')
        setStaff(s.staff)
      })
      .catch(() => setStaff([]))
  }, [])
  useEffect(load, [load])

  const members = (staff ?? [])
    .filter((s) => s.active && (s.role === 'vet' || s.role === 'expert'))
    .sort((a, b) => a.role.localeCompare(b.role) || (a.display_name || a.email).localeCompare(b.display_name || b.email, intlLocale))

  const onRemove = async (u: BackendManagedUser) => {
    const name = u.display_name || u.email
    if (!(await ask({ text: t('team.removeConfirm', { name }), action: t('team.remove'), danger: true }))) return
    setRemoving(u.email)
    try {
      await removeClinicStaff(u.email)
      setSelected(null)
      pushToast({ tone: 'success', title: t('team.removed', { name }) })
      load()
    } catch (err) {
      pushToast({ tone: 'error', title: t('team.manageTitle'), body: presentApiError(err, t).message })
    } finally {
      setRemoving(null)
    }
  }

  return (
    <Card className="lg:col-span-2">
      {confirmDialog}
      <CardHeader
        title={t('team.manageTitle')}
        subtitle={t('team.manageHint')}
        icon={<UsersRound className="h-5 w-5" />}
        action={
          formOpen ? null : (
            <Button size="sm" className="shrink-0 whitespace-nowrap" icon={<UserPlus className="h-4 w-4" />} onClick={() => setFormOpen(true)}>
              {t('team.addMember')}
            </Button>
          )
        }
      />
      <div className="space-y-4 p-5">
        {staff ? <ClinicNameCard key={clinicName} name={clinicName} onSaved={setClinicName} /> : null}
        {formOpen ? (
          <ClinicStaffForm
            defaultRole="vet"
            onClose={() => setFormOpen(false)}
            onAdded={(u) => {
              setFormOpen(false)
              pushToast({ tone: 'success', title: t('team.added', { name: u.display_name || u.email }) })
              load()
            }}
          />
        ) : null}

        {staff === null ? (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('common.loading')}
          </p>
        ) : members.length ? (
          <ul className="divide-y divide-slate-100">
            {members.map((u) => (
              <li key={u.email} className="flex items-center justify-between gap-3 py-2.5">
                <button
                  type="button"
                  onClick={() => setSelected(u)}
                  className="-mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1 text-left transition hover:bg-slate-50"
                >
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ring-1 ${
                      u.role === 'expert' ? 'bg-teal-50 text-teal-700 ring-teal-100' : 'bg-sky-50 text-sky-700 ring-sky-100'
                    }`}
                  >
                    {reviewerInitials(u.display_name || u.email)}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-navy-900">{u.display_name || u.email}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {u.role === 'expert' ? t('team.roleRadiologist') : t('team.roleVet')} · {u.email}
                    </span>
                    {u.role === 'expert' && currentLeave(u.away_until) ? (
                      <span className="mt-1 mr-1.5 inline-flex rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800 ring-1 ring-inset ring-sky-200">
                        {t('team.awayUntil', { date: fmtDate(u.away_until ?? undefined, locale) })}
                      </span>
                    ) : null}
                    <StaffActivity user={u} />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void onRemove(u)}
                  disabled={removing === u.email}
                  aria-label={`${u.display_name || u.email} — ${t('team.remove')}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-rose-600 ring-1 ring-inset ring-rose-200 transition hover:bg-rose-50 disabled:opacity-50"
                >
                  <UserMinus className="h-3.5 w-3.5" aria-hidden />
                  <span className="hidden sm:inline">{t('team.remove')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{t('team.manageEmpty')}</p>
        )}
      </div>
      <StaffProfileModal
        user={selected}
        onClose={() => setSelected(null)}
        onSaved={(u) => {
          setSelected(u)
          load()
        }}
        onRemove={(u) => void onRemove(u)}
      />
    </Card>
  )
}

/** Last sign-in under a staff member's name; a soft warning when the account looks unused. */
function StaffActivity({ user }: { user: BackendManagedUser }) {
  const { t, intlLocale } = useLocale()
  if (user.must_change_password) {
    return (
      <span className="mt-1 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
        {t('team.pendingFirstLogin')}
      </span>
    )
  }
  const seen = lastSeen(user.last_login_at, intlLocale)
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
        <Clock className="h-3 w-3" aria-hidden />
        {seen ? t('team.lastLogin', { date: seen.text }) : t('team.neverLoggedIn')}
      </span>
      {seen?.inactive ? (
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
          {t('team.inactive')}
        </span>
      ) : null}
    </span>
  )
}
