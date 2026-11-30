import { useState, type FormEvent } from 'react'
import { KeyRound, LogOut } from 'lucide-react'
import { Button } from '../../shared/ui/Button'
import { PasswordStrength, usePasswordError } from './PasswordStrength'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { setBackendTokens } from '../../shared/auth/session'
import { backendChangePassword } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'

/**
 * Full-screen step after signing in with a temporary password (set by the clinic owner).
 * The backend refuses every other call until the password is changed.
 */
export default function ForcePasswordChange({ onDone }: { onDone: () => void }) {
  const { t } = useLocale()
  const { user, signOut, pushToast } = useApp()
  const passwordError = usePasswordError()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const weak = passwordError(next)
    if (weak) return setError(weak)
    if (next !== confirm) return setError(t('auth.passwordsDontMatch'))
    if (next === current) return setError(t('apiErrors.password_reused'))
    setBusy(true)
    try {
      setBackendTokens(await backendChangePassword(current, next))
      pushToast({ tone: 'success', title: t('settings.passwordChanged'), body: t('auth.tempPasswordDone') })
      onDone()
    } catch (err) {
      setError(presentApiError(err, t).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 via-white to-teal-50 px-4 py-10">
      <form
        onSubmit={onSubmit}
        noValidate
        className="w-full max-w-md rounded-3xl bg-white p-6 shadow-[0_10px_40px_-16px_rgba(15,23,42,0.35)] ring-1 ring-slate-200 sm:p-8"
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 text-teal-700 ring-1 ring-teal-100">
          <KeyRound className="h-6 w-6" aria-hidden />
        </span>
        <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-[#102a43]">{t('auth.tempPasswordTitle')}</h1>
        <p className="mt-2 text-sm text-slate-600">{t('auth.tempPasswordBody', { name: user?.name ?? '' })}</p>

        <div className="mt-6 space-y-3">
          <label className="label block">
            {t('auth.tempPasswordCurrent')}
            <input
              className="input mt-1"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
            />
          </label>
          <label className="label block">
            {t('auth.newPassword')}
            <input
              className="input mt-1"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
            />
            <PasswordStrength password={next} />
          </label>
          <label className="label block">
            {t('auth.confirmPassword')}
            <input
              className="input mt-1"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
          </label>
        </div>

        {error ? (
          <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">
            {error}
          </p>
        ) : null}

        <Button type="submit" className="mt-6 w-full" disabled={busy || !current || !next || !confirm}>
          {busy ? t('common.loading') : t('auth.tempPasswordSubmit')}
        </Button>
        <button
          type="button"
          onClick={signOut}
          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800"
        >
          <LogOut className="h-4 w-4" aria-hidden />
          {t('settings.signOut')}
        </button>
      </form>
    </main>
  )
}
