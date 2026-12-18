import { useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Lock, Mail, MailCheck, UserRound } from 'lucide-react'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import {
  AuthHero,
  AuthPageShell,
  authLightButtonClass,
  authLightCardClass,
  authLightInputClass,
} from '../../shared/ui/AuthPageShell'
import { PasswordStrength, usePasswordError } from './PasswordStrength'
import { userErrorMessage } from '../../shared/lib/apiErrors'
import { BackendUnavailableError, backendRegister } from '../../shared/api'
import { ResendVerification } from './ResendVerification'

// B2B: only veterinarians can sign up. They verify their email (issue #41), then an admin
// assigns a clinic and activates the account; sign-up itself never signs anyone in.
const SIGNUP_ROLE = 'vet' as const

export default function Register() {
  const { t } = useLocale()
  const passwordError = usePasswordError()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pendingEmail, setPendingEmail] = useState<string | null>(null)

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    const weak = passwordError(password)
    if (weak) return setError(weak)
    if (password !== confirm) return setError(t('auth.passwordsDontMatch'))
    setBusy(true)
    try {
      // Same answer whether or not the address already has an account (no email-exists leak).
      const res = await backendRegister({ email, password, role: SIGNUP_ROLE, display_name: name.trim() || undefined })
      setPendingEmail(res.email)
    } catch (err) {
      setError(err instanceof BackendUnavailableError ? t('auth.backendUnreachable') : userErrorMessage(err, t) || t('auth.loginFailed'))
    } finally {
      setBusy(false)
    }
  }

  const field = (
    label: string,
    icon: ReactNode,
    input: { type?: string; autoComplete: string; value: string; onChange: (v: string) => void; maxLength?: number; placeholder?: string },
  ) => (
    <label className="mt-4 block text-xs font-medium text-navy-700">
      {label}
      <div className="relative mt-1.5">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky-500">{icon}</span>
        <input
          className={authLightInputClass}
          type={input.type ?? 'text'}
          autoComplete={input.autoComplete}
          value={input.value}
          onChange={(e) => input.onChange(e.target.value)}
          maxLength={input.maxLength}
          placeholder={input.placeholder}
          required={input.type !== undefined}
        />
      </div>
    </label>
  )

  return (
    <AuthPageShell
      current="register"
      hero={
        <AuthHero
          eyebrow={t('auth.registerEyebrow')}
          title={
            <>
              {t('auth.registerHero')}
              <span className="text-sky-600">{t('auth.registerHeroAccent')}</span>
            </>
          }
          body={t('auth.registerBody')}
          points={[t('auth.registerStep1'), t('auth.registerStep2'), t('auth.registerStep3')]}
        />
      }
    >
      {pendingEmail ? (
        <div className={authLightCardClass} role="status">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-100">
              <MailCheck className="h-5 w-5" aria-hidden />
            </span>
            <h2 className="text-lg font-semibold text-navy-900">{t('auth.registerCheckInboxTitle')}</h2>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-navy-600">{t('auth.registerCheckInboxBody')}</p>
          <p className="mt-3 rounded-lg bg-sky-50 px-3 py-2 font-mono text-xs text-navy-700 ring-1 ring-inset ring-sky-100">{pendingEmail}</p>
          <p className="mt-3 text-xs leading-relaxed text-navy-500">{t('auth.registerCheckInboxHint')}</p>
          <ResendVerification email={pendingEmail} light />
          <LocalizedLink to="/giris" className="mt-5 inline-flex text-sm font-semibold text-sky-600 hover:underline">
            {t('auth.backToLogin')}
          </LocalizedLink>
        </div>
      ) : (
        <form onSubmit={onSubmit} noValidate className={authLightCardClass}>
          <h2 className="text-lg font-semibold text-navy-900">{t('auth.registerTitle')}</h2>
          <p className="mt-1 text-sm text-navy-500">{t('auth.registerSubtitle')}</p>

          {field(t('auth.fullName'), <UserRound className="h-4 w-4" aria-hidden />, {
            autoComplete: 'name',
            value: name,
            onChange: setName,
            maxLength: 80,
          })}
          {field(t('auth.email'), <Mail className="h-4 w-4" aria-hidden />, {
            type: 'email',
            autoComplete: 'email',
            value: email,
            onChange: setEmail,
            placeholder: 'vet@klinik.com',
          })}
          {field(t('auth.password'), <Lock className="h-4 w-4" aria-hidden />, {
            type: 'password',
            autoComplete: 'new-password',
            value: password,
            onChange: setPassword,
            placeholder: '••••••••',
          })}
          <PasswordStrength password={password} />
          {field(t('auth.confirmPassword'), <Lock className="h-4 w-4" aria-hidden />, {
            type: 'password',
            autoComplete: 'new-password',
            value: confirm,
            onChange: setConfirm,
            placeholder: '••••••••',
          })}

          {error && (
            <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
              {error}
            </p>
          )}

          <Button
            type="submit"
            className={`mt-5 w-full ${authLightButtonClass}`}
            size="lg"
            disabled={busy}
            icon={<ArrowRight className="h-4 w-4" />}
          >
            {busy ? t('common.loading') : t('auth.submitRegister')}
          </Button>

          <p className="mt-4 text-center text-sm text-navy-600">
            {t('auth.haveAccount')}{' '}
            <LocalizedLink to="/giris" className="font-semibold text-sky-600 hover:underline">
              {t('auth.goLogin')}
            </LocalizedLink>
          </p>
        </form>
      )}
    </AuthPageShell>
  )
}
