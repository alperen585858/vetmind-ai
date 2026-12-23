import { useEffect, useState } from 'react'
import { Copy, KeyRound, Loader2, MailCheck, ShieldCheck, X } from 'lucide-react'
import { PageHeader } from '../../shared/ui/PageHeader'
import { Card, CardHeader } from '../../shared/ui/Card'
import { Button } from '../../shared/ui/Button'
import { EmptyState } from '../../shared/ui/EmptyState'
import { useLocale } from '../../shared/shell/LocaleContext'
import {
  createManagedUser,
  createPasswordResetLink,
  listClinics,
  listManagedUsers,
  resetManagedUserMfa,
  updateManagedUser,
} from '../../shared/api'
import type { BackendClinicSummary, BackendManagedUser } from '../../shared/types'
import { MfaPolicyCard } from './MfaPolicyCard'
import { useConfirm } from '../../shared/ui/useConfirm'

/** Active accounts in these roles must belong to a clinic (the backend enforces it). */
const CLINIC_REQUIRED_ROLES = new Set(['vet', 'expert', 'clinic_owner'])
const DEFAULT_CLINIC = 'clinic-demo-a'

function needsClinicToActivate(u: BackendManagedUser): boolean {
  return !u.active && CLINIC_REQUIRED_ROLES.has(u.role) && !u.clinic_id
}

/** Issue #41: self-registered accounts stay unverified until the emailed link is opened. */
function isUnverified(u: BackendManagedUser): boolean {
  return u.email_verified === false
}

export default function AdminUsers() {
  const { t } = useLocale()
  const [ask, confirmDialog] = useConfirm()
  const [users, setUsers] = useState<BackendManagedUser[]>([])
  const [clinics, setClinics] = useState<BackendClinicSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [forceChange, setForceChange] = useState(true)
  const [role, setRole] = useState('vet')
  const [clinic, setClinic] = useState(DEFAULT_CLINIC)
  const [saving, setSaving] = useState(false)
  // Clinic typed per pending row (self-registered vets have none until an admin assigns it).
  const [activationClinic, setActivationClinic] = useState<Record<string, string>>({})
  const [updating, setUpdating] = useState<string | null>(null)
  const [resetLink, setResetLink] = useState<{ email: string; link: string; minutes: number } | null>(null)
  const [copied, setCopied] = useState(false)

  const clinicNames = Object.fromEntries(clinics.filter((c) => c.name).map((c) => [c.clinic_id, c.name as string]))

  const load = () => {
    setLoading(true)
    // Known clinics for the pickers; the page still works (free text) if this list fails.
    void listClinics().then(setClinics).catch(() => setClinics([]))
    void listManagedUsers()
      .then(setUsers)
      .catch((e) => setError(e instanceof Error ? e.message : t('admin.loadUsersFail')))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onCreate = async () => {
    setSaving(true)
    setError(null)
    try {
      await createManagedUser({
        email,
        password,
        role,
        clinic_id: role === 'admin' ? undefined : clinic,
        display_name: email.split('@')[0],
        must_change_password: forceChange,
      })
      setEmail('')
      setPassword('')
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.createFail'))
    } finally {
      setSaving(false)
    }
  }

  const onToggleActive = async (u: BackendManagedUser) => {
    setUpdating(u.email)
    setError(null)
    try {
      if (needsClinicToActivate(u)) {
        const clinicId = (activationClinic[u.email] ?? DEFAULT_CLINIC).trim()
        await updateManagedUser(u.email, { active: true, clinic_id: clinicId })
      } else {
        await updateManagedUser(u.email, { active: !u.active })
      }
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.updateFail'))
    } finally {
      setUpdating(null)
    }
  }

  const onMarkVerified = async (u: BackendManagedUser) => {
    setUpdating(u.email)
    setError(null)
    try {
      await updateManagedUser(u.email, { email_verified: true })
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.updateFail'))
    } finally {
      setUpdating(null)
    }
  }

  const onResetMfa = async (u: BackendManagedUser) => {
    if (!(await ask({ text: t('admin.mfaResetConfirm', { email: u.email }), action: t('admin.mfaReset'), danger: true }))) return
    setUpdating(u.email)
    setError(null)
    try {
      await resetManagedUserMfa(u.email)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.updateFail'))
    } finally {
      setUpdating(null)
    }
  }

  const onResetLink = async (u: BackendManagedUser) => {
    setUpdating(u.email)
    setError(null)
    setCopied(false)
    try {
      const res = await createPasswordResetLink(u.email)
      setResetLink({ email: res.email, link: res.link, minutes: Math.round(res.expires_in / 60) })
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.updateFail'))
    } finally {
      setUpdating(null)
    }
  }

  const onCopy = async () => {
    if (!resetLink) return
    try {
      await navigator.clipboard.writeText(resetLink.link)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <>
      {confirmDialog}
      <PageHeader
        title={t('admin.usersTitle')}
        subtitle={t('admin.usersSubtitle')}
        crumbs={[{ label: t('admin.crumbSystem'), to: '/' }, { label: t('admin.crumbUsers') }]}
      />
      <div className="mb-5 overflow-hidden rounded-[1.25rem] bg-gradient-to-r from-slate-900 via-slate-800 to-emerald-950 px-5 py-4 text-white shadow-soft">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-300/90">{t('admin.crumbUsers')}</p>
        <p className="mt-1 text-sm text-slate-300">{t('admin.usersSubtitle')}</p>
      </div>
      {error && (
        <p className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">{error}</p>
      )}
      {resetLink && (
        <div role="status" className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-navy-800">
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium">{t('admin.resetLinkTitle', { email: resetLink.email })}</p>
            <button
              type="button"
              aria-label={t('admin.close')}
              className="text-navy-500 hover:text-navy-800"
              onClick={() => setResetLink(null)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              readOnly
              aria-label={t('admin.resetLink')}
              className="input h-8 min-w-0 flex-1 font-mono text-xs"
              value={resetLink.link}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button size="sm" variant="secondary" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void onCopy()}>
              {copied ? t('admin.copied') : t('admin.copyLink')}
            </Button>
          </div>
          <p className="mt-2 text-xs text-navy-600">{t('admin.resetLinkHint', { minutes: resetLink.minutes })}</p>
        </div>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-1">
          <Card className="p-5">
            <CardHeader title={t('admin.newUser')} icon={<ShieldCheck className="h-5 w-5" />} />
            <div className="space-y-3">
              <label className="label">
                {t('common.email')}
                <input className="input mt-1" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label className="label">
                {t('common.password')}
                <input className="input mt-1" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-600"
                  checked={forceChange}
                  onChange={(e) => setForceChange(e.target.checked)}
                />
                <span>{t('admin.forcePasswordChange')}</span>
              </label>
              <label className="label">
                {t('admin.role')}
                <select className="input mt-1" value={role} onChange={(e) => setRole(e.target.value)}>
                  {(['vet', 'expert', 'clinic_owner', 'admin'] as const).map((r) => (
                    <option key={r} value={r}>
                      {t(`roles.${r}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="label">
                {t('admin.clinicId')}
                <input
                  className="input mt-1"
                  list="admin-known-clinics"
                  value={clinic}
                  onChange={(e) => setClinic(e.target.value)}
                  disabled={role === 'admin'}
                />
              </label>
              <datalist id="admin-known-clinics">
                {clinics.map((c) => (
                  <option key={c.clinic_id} value={c.clinic_id}>
                    {c.name ? `${c.name} · ${c.active_members}/${c.members}` : `${c.active_members}/${c.members}`}
                  </option>
                ))}
              </datalist>
              <Button onClick={() => void onCreate()} disabled={saving || !email.includes('@') || password.length < 8}>
                {saving ? t('admin.saving') : t('admin.create')}
              </Button>
            </div>
          </Card>
          <MfaPolicyCard />
        </div>
        <Card className="xl:col-span-2">
          <CardHeader title={t('admin.directory')} subtitle={t('admin.userCount', { count: users.length })} />
          {loading ? (
            <p className="flex items-center gap-2 px-5 pb-5 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> {t('common.loading')}
            </p>
          ) : users.length === 0 ? (
            <EmptyState compact icon={<ShieldCheck className="h-5 w-5" />} title={t('admin.noUsers')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100">
                <thead className="bg-slate-50/80">
                  <tr>
                    <th className="th">{t('common.email')}</th>
                    <th className="th">{t('admin.role')}</th>
                    <th className="th">{t('admin.clinicId')}</th>
                    <th className="th">{t('common.status')}</th>
                    <th className="th">{t('admin.mfaColumn')}</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => (
                    <tr key={u.email}>
                      <td className="td text-sm">
                        {u.email}
                        {u.must_change_password ? (
                          <span className="ml-2 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                            {t('team.pendingFirstLogin')}
                          </span>
                        ) : null}
                      </td>
                      <td className="td text-xs">{t(`roles.${u.role}`)}</td>
                      <td className="td text-xs">
                        {needsClinicToActivate(u) ? (
                          <input
                            className="input h-8 w-36 text-xs"
                            list="admin-known-clinics"
                            aria-label={`${t('admin.clinicToActivate')}: ${u.email}`}
                            placeholder={DEFAULT_CLINIC}
                            value={activationClinic[u.email] ?? DEFAULT_CLINIC}
                            onChange={(e) =>
                              setActivationClinic((prev) => ({ ...prev, [u.email]: e.target.value }))
                            }
                          />
                        ) : u.clinic_id ? (
                          <>
                            {clinicNames[u.clinic_id] ? (
                              <span className="block text-navy-900">{clinicNames[u.clinic_id]}</span>
                            ) : null}
                            <span className="font-mono text-slate-500">{u.clinic_id}</span>
                            {u.role === 'clinic_owner' && !u.active ? (
                              <span className="mt-1 block w-fit rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800 ring-1 ring-inset ring-sky-200">
                                {t('admin.newClinicSignup')}
                              </span>
                            ) : null}
                          </>
                        ) : (
                          t('common.dash')
                        )}
                      </td>
                      <td className="td text-xs">
                        {isUnverified(u) ? (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 font-medium text-rose-800">
                            {t('admin.emailUnverified')}
                          </span>
                        ) : needsClinicToActivate(u) ? (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                            {t('admin.pendingApproval')}
                          </span>
                        ) : u.active ? (
                          t('admin.activeStaff')
                        ) : (
                          t('admin.inactiveStaff')
                        )}
                      </td>
                      <td className="td text-xs">
                        {u.mfa_enabled ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">{t('admin.mfaOn')}</span>
                        ) : (
                          <span className="text-slate-500">{t('admin.mfaOff')}</span>
                        )}
                      </td>
                      <td className="td">
                        {u.mfa_enabled && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="mr-2"
                            disabled={updating === u.email}
                            title={t('admin.mfaResetHint')}
                            onClick={() => void onResetMfa(u)}
                          >
                            {t('admin.mfaReset')}
                          </Button>
                        )}
                        {isUnverified(u) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="mr-2"
                            icon={<MailCheck className="h-3.5 w-3.5" />}
                            disabled={updating === u.email}
                            title={t('admin.markVerifiedHint')}
                            onClick={() => void onMarkVerified(u)}
                          >
                            {t('admin.markVerified')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={
                            updating === u.email ||
                            (!u.active && isUnverified(u)) ||
                            (needsClinicToActivate(u) && !(activationClinic[u.email] ?? DEFAULT_CLINIC).trim())
                          }
                          onClick={() => void onToggleActive(u)}
                        >
                          {u.active ? t('admin.deactivate') : t('admin.activate')}
                        </Button>
                        {u.active && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="ml-2"
                            icon={<KeyRound className="h-3.5 w-3.5" />}
                            disabled={updating === u.email}
                            onClick={() => void onResetLink(u)}
                          >
                            {t('admin.resetLink')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  )
}
