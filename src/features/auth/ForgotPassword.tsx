import { useState, type FormEvent } from 'react'
import { ArrowRight, KeyRound, MailCheck } from 'lucide-react'
import { AuthCard, AuthError, authButtonClass, authInputClass } from '../../shared/ui/AuthCard'
import { Button } from '../../shared/ui/Button'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { BackendUnavailableError, backendForgotPassword } from '../../shared/api'
import { useNoEmail } from './lib/useNoEmail'
import { presentApiError } from '../../shared/lib/apiErrors'

export default function ForgotPassword() {
  const { t } = useLocale()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const noEmail = useNoEmail()

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await backendForgotPassword(email.trim())
      setSent(true)
    } catch (err) {
      setError(
        err instanceof BackendUnavailableError
          ? presentApiError(err, t).message
          : err instanceof Error
            ? err.message
            : t('auth.loginFailed'),
      )
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <AuthCard icon={<MailCheck className="h-5 w-5" />} title={t('auth.forgotSentTitle')}>
        <p className="text-sm leading-relaxed text-navy-700" role="status">
          {t('auth.forgotSentBody')}
        </p>
        <LocalizedLink to="/giris" className="mt-5 inline-flex text-sm font-semibold text-sky-600 hover:underline">
          {t('auth.backToLogin')}
        </LocalizedLink>
      </AuthCard>
    )
  }

  if (noEmail) {
    return (
      <AuthCard icon={<KeyRound className="h-5 w-5" />} title={t('auth.forgotTitle')}>
        <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t('auth.forgotNoEmail')}
        </p>
        <LocalizedLink to="/giris" className="mt-5 inline-flex text-sm font-semibold text-sky-600 hover:underline">
          {t('auth.backToLogin')}
        </LocalizedLink>
      </AuthCard>
    )
  }

  return (
    <AuthCard icon={<KeyRound className="h-5 w-5" />} title={t('auth.forgotTitle')} subtitle={t('auth.forgotSubtitle')}>
      <form onSubmit={onSubmit}>
        <label className="block text-xs font-medium text-navy-700">
          {t('auth.email')}
          <input
            className={`${authInputClass} mt-1.5`}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
          />
        </label>
        <AuthError message={error} />
        <Button
          type="submit"
          className={`mt-5 w-full ${authButtonClass}`}
          size="lg"
          disabled={busy || !email.includes('@')}
          icon={<ArrowRight className="h-4 w-4" />}
        >
          {busy ? t('common.loading') : t('auth.forgotSubmit')}
        </Button>
        <p className="mt-4 text-center text-sm">
          <LocalizedLink to="/giris" className="font-semibold text-sky-600 hover:underline">
            {t('auth.backToLogin')}
          </LocalizedLink>
        </p>
      </form>
    </AuthCard>
  )
}
