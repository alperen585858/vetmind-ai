import { useState, type FormEvent } from 'react'
import { UserPlus, X } from 'lucide-react'
import { useLocale } from '../../shared/shell/LocaleContext'
import { addClinicStaff } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import type { BackendManagedUser } from '../../shared/types'

export type StaffRole = 'vet' | 'expert'

/** Clinic owner: add a vet or radiologist to the clinic (name, email, role, temporary password). */
export function ClinicStaffForm({
  defaultRole,
  onAdded,
  onClose,
}: {
  defaultRole: StaffRole
  onAdded: (user: BackendManagedUser) => void
  onClose: () => void
}) {
  const { t } = useLocale()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<StaffRole>(defaultRole)
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const user = await addClinicStaff({ display_name: name.trim(), email: email.trim(), role, password })
      onAdded(user)
    } catch (err) {
      setError(presentApiError(err, t).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      onSubmit={submit}
      className="rounded-2xl bg-slate-50/80 p-4 ring-1 ring-slate-200"
      aria-labelledby="clinic-staff-form-title"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="clinic-staff-form-title" className="flex items-center gap-2 font-display text-lg font-semibold text-[#102a43]">
            <UserPlus className="h-5 w-5 text-teal-600" aria-hidden />
            {t('team.addTitle')}
          </h2>
          <p className="mt-1 text-xs text-slate-500">{t('team.addHint')}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('team.cancel')}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm font-medium text-slate-700">
          {t('team.fieldName')}
          <input
            className="input mt-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('team.fieldNamePlaceholder')}
            required
            minLength={2}
            maxLength={120}
            autoComplete="off"
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          {t('team.fieldEmail')}
          <input
            className="input mt-1"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={120}
            autoComplete="off"
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          {t('team.fieldRole')}
          <select className="input mt-1" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            <option value="vet">{t('team.roleVet')}</option>
            <option value="expert">{t('team.roleRadiologist')}</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          {t('team.fieldPassword')}
          <input
            className="input mt-1"
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            maxLength={200}
            autoComplete="new-password"
            aria-describedby="clinic-staff-password-hint"
          />
          <span id="clinic-staff-password-hint" className="mt-1 block text-[11px] font-normal text-slate-400">
            {t('team.fieldPasswordHint')}
          </span>
        </label>
      </div>

      {error ? (
        <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50"
        >
          {t('team.cancel')}
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-xl bg-teal-600 px-4 py-2 text-sm font-semibold text-white shadow-[0_4px_12px_-4px_rgba(13,148,136,0.7)] transition hover:bg-teal-700 disabled:opacity-50"
        >
          {saving ? t('team.saving') : t('team.save')}
        </button>
      </div>
    </form>
  )
}
