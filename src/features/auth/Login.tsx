import { startTransition, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { ArrowRight, Lock, Mail, UserRound } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { LanguageSwitcher } from '../../shared/shell/LanguageSwitcher'
import { Button } from '../../shared/ui/Button'
import {
  backendAccountSession,
  listDemoCredentials,
  postLoginPath,
  setBackendTokens,
  setProtectedTokenMode,
  type DemoSession,
} from '../../shared/auth/session'
import { userErrorMessage } from '../../shared/lib/apiErrors'
import {
  BackendUnavailableError,
  backendAuthStatus,
  backendLogin,
  isMfaChallenge,
  type BackendMfaChallenge,
  type BackendTokenResponse,
} from '../../shared/api'
import { MfaCodeStep } from './MfaCodeStep'
import { safeInternalPath } from '../../shared/lib/safePath'
import type { Role } from '../../shared/types'

export default function Login() {
  const { signIn, pushToast } = useApp()
  const { t, locale } = useLocale()
  const nav = useLocalizedNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [authEnabled, setAuthEnabled] = useState(false)
  const [deploymentMode, setDeploymentMode] = useState('demo')
  const [statusLoaded, setStatusLoaded] = useState(false)
  // Issue #107: set after a right password on an account with two-step sign-in.
  const [challenge, setChallenge] = useState<BackendMfaChallenge | null>(null)
  const [params] = useSearchParams()
  const sessionExpired = params.get('expired') === '1'
  const returnPath = safeInternalPath(params.get('next'))

  const roleLabel = (role: Role) => t(`roles.${role}`)
  const lockedMode = authEnabled || deploymentMode === 'protected'

  useEffect(() => {
    let cancelled = false
    void backendAuthStatus()
      .then((s) => {
        if (cancelled) return
        setAuthEnabled(Boolean(s.auth_enabled))
        setDeploymentMode(String(s.deployment_mode || 'demo'))
        setProtectedTokenMode(Boolean(s.auth_enabled || s.deployment_mode === 'protected'))
        setStatusLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setStatusLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const finishSignIn = (tokenRes: BackendTokenResponse) => {
    setChallenge(null)
    setBackendTokens(tokenRes)
    const session: DemoSession = backendAccountSession(tokenRes.email, tokenRes.role, tokenRes.display_name)
    // Router navigations run as transitions; sign in within the same one so the signed-in
    // tree never renders /giris (its redirect to / would win over the target below).
    startTransition(() => {
      signIn(session)
      if (tokenRes.password_change_required) {
        // Temporary password: the app shows the "choose your password" screen first.
        nav('/')
        return
      }
      if (tokenRes.mfa_setup_required) {
        // Role requires 2FA: this session can only set it up (backend enforces it).
        pushToast({ tone: 'warning', title: t('auth.mfaSetupRequiredTitle'), body: t('auth.mfaSetupRequiredBody') })
        nav('/ayarlar?mfa=kurulum')
        return
      }
      pushToast({
        tone: 'success',
        title: t('auth.loginSuccess'),
        body: `${session.name} · ${roleLabel(session.role)}`,
      })
      nav(returnPath !== '/' ? returnPath : postLoginPath(session.role, locale))
    })
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      // Every account lives on the backend (seed demo users, sign-ups, admin-created users).
      const status = await backendAuthStatus()
      setProtectedTokenMode(Boolean(status.auth_enabled || status.deployment_mode === 'protected'))
      const res = await backendLogin(email, password)
      if (isMfaChallenge(res)) {
        setChallenge(res)
        return
      }
      finishSignIn(res)
    } catch (err) {
      setError(err instanceof BackendUnavailableError ? t('auth.backendUnreachable') : userErrorMessage(err, t) || t('auth.loginFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-sky-50 font-display text-navy-900">
      <header className="sticky top-0 z-40 border-b border-sky-100/80 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-[72px] max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <LocalizedLink to="/" className="flex items-center gap-3" aria-label={t('landing.homeAria')}>
            <span className="relative flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-sky-300 via-sky-500 to-navy-800 shadow-md ring-2 ring-sky-100">
              <span className="text-lg font-bold tracking-tight text-white">V</span>
            </span>
            <span className="leading-tight">
              <span className="block text-[1.35rem] font-bold tracking-tight text-navy-900">VetMind</span>
              <span className="block text-[0.7rem] font-medium uppercase tracking-[0.18em] text-sky-500">
                {t('landing.tagline')}
              </span>
            </span>
          </LocalizedLink>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <LanguageSwitcher persistRemote={false} size="sm" />
            <LocalizedLink
              to="/giris"
              className="inline-flex items-center gap-2 rounded-full bg-sky-500 px-4 py-2 text-sm font-semibold text-white shadow-sm ring-2 ring-sky-200"
              aria-current="page"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden />
              {t('landing.login')}
            </LocalizedLink>
            <LocalizedLink
              to="/kayit"
              className="inline-flex items-center gap-2 rounded-full border border-sky-400 bg-white px-4 py-2 text-sm font-semibold text-sky-600 transition hover:bg-sky-50"
            >
              <UserRound className="h-3.5 w-3.5" aria-hidden />
              {t('landing.register')}
            </LocalizedLink>
          </div>
        </div>
      </header>

      <main className="relative flex flex-1 overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-sky-100 via-sky-50 to-white" />
        <div className="pointer-events-none absolute -left-24 top-10 h-72 w-72 rounded-full bg-sky-300/30 blur-3xl" />
        <div className="pointer-events-none absolute -right-16 bottom-0 h-80 w-80 rounded-full bg-navy-800/10 blur-3xl" />

        <div className="relative mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-12 sm:px-6 lg:flex-row lg:items-center lg:gap-16 lg:px-8 lg:py-16">
          <div className="flex-1">
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-sky-600">{t('auth.loginEyebrow')}</p>
            <h1 className="mt-3 max-w-xl text-3xl font-bold leading-tight tracking-tight text-navy-900 sm:text-4xl lg:text-5xl">
              {t('auth.loginHero')}
              <span className="text-sky-600">{t('auth.loginHeroAccent')}</span>
              {t('auth.loginHeroRest')}
            </h1>
            <p className="mt-5 max-w-lg text-base leading-relaxed text-navy-600">
              {t('auth.loginBody')}
            </p>
            <ul className="mt-8 space-y-2 text-sm text-navy-700">
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
                {t('auth.loginBullet1')}
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
                {t('auth.loginBullet2')}
              </li>
            </ul>
          </div>

          <div className="w-full max-w-md shrink-0">
            {challenge ? (
              <MfaCodeStep
                challenge={challenge}
                onDone={finishSignIn}
                onCancel={() => {
                  setChallenge(null)
                  setPassword('')
                }}
              />
            ) : (
            <form
              onSubmit={onSubmit}
              className="rounded-2xl border border-sky-100 bg-white p-6 shadow-[0_12px_40px_rgba(14,165,233,0.12)] sm:p-7"
            >
              <h2 className="text-lg font-semibold text-navy-900">{t('auth.loginTitle')}</h2>
              {sessionExpired && (
                <p role="status" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
                  {t('auth.sessionExpired')}
                </p>
              )}
              <p className="mt-1 text-sm text-navy-500">{t('auth.loginSubtitle')}</p>

              <label className="mt-5 block text-xs font-medium text-navy-700">
                {t('auth.email')}
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sky-500" />
                  <input
                    className="input w-full border-sky-100 bg-sky-50/50 pl-10 focus:border-sky-500 focus:ring-sky-500/20"
                    type="email"
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="vet@demo.local"
                    required
                  />
                </div>
              </label>

              <label className="mt-4 block text-xs font-medium text-navy-700">
                {t('auth.password')}
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sky-500" />
                  <input
                    className="input w-full border-sky-100 bg-sky-50/50 pl-10 focus:border-sky-500 focus:ring-sky-500/20"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                  />
                </div>
              </label>
              <div className="mt-2 flex items-center justify-between gap-2">
                {statusLoaded && deploymentMode === 'demo' && !lockedMode ? (
                  <button
                    type="button"
                    className="text-xs font-medium text-sky-600 hover:underline"
                    onClick={() => {
                      setEmail('vet@demo.local')
                      setPassword('demo1234')
                    }}
                  >
                    {t('auth.fillDemo')}
                  </button>
                ) : (
                  <span />
                )}
                <LocalizedLink to="/sifremi-unuttum" className="text-xs font-medium text-sky-600 hover:underline">
                  {t('auth.forgotLink')}
                </LocalizedLink>
              </div>

              {error && (
                <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  {error}
                </p>
              )}

              <Button
                type="submit"
                className="mt-5 w-full !bg-sky-500 hover:!bg-sky-600 focus-visible:!outline-sky-500"
                size="lg"
                disabled={busy}
                icon={<ArrowRight className="h-4 w-4" />}
              >
                {busy ? t('common.loading') : t('auth.submitLogin')}
              </Button>

              {statusLoaded ? (
                <p
                  className={`mt-4 rounded-lg px-3 py-2 text-xs leading-relaxed ring-1 ring-inset ${
                    lockedMode
                      ? 'bg-amber-50 text-amber-950 ring-amber-200'
                      : 'bg-sky-50 text-navy-700 ring-sky-100'
                  }`}
                >
                  {deploymentMode === 'protected'
                    ? t('auth.modeProtectedBanner')
                    : authEnabled
                      ? t('auth.modeAuthOnBanner')
                      : t('auth.modeDemoBanner')}
                </p>
              ) : null}

              <p className="mt-4 text-center text-sm text-navy-600">
                {t('auth.noAccount')}{' '}
                <LocalizedLink to="/kayit" className="font-semibold text-sky-600 hover:underline">
                  {t('auth.goRegister')}
                </LocalizedLink>
              </p>
            </form>
            )}

            <div className="mt-4 rounded-xl border border-sky-100 bg-white/80 p-4 text-xs text-navy-600">
              <p className="font-semibold text-navy-800">{t('auth.demoAccounts')}</p>
              <p className="mt-1 text-navy-500">
                {lockedMode ? t('auth.demoHintAuthOn') : t('auth.demoHint')}
              </p>
              <ul className="mt-2 space-y-1">
                {listDemoCredentials().map((c) => (
                  <li key={c.email}>
                    {lockedMode ? (
                      <span className="text-navy-500">
                        {c.email} · {roleLabel(c.role)}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="text-left transition hover:text-sky-700"
                        onClick={() => {
                          setEmail(c.email)
                          setPassword(c.password)
                        }}
                      >
                        {c.email} · {roleLabel(c.role)}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-sky-100 bg-navy-950 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 text-center sm:flex-row sm:text-left">
          <p className="text-sm text-sky-200/80">
            {t('landing.footer', { year: new Date().getFullYear() })}
          </p>
          <div className="flex gap-4 text-sm text-sky-300/90">
            <LocalizedLink to="/" className="hover:text-white">
              {t('common.home')}
            </LocalizedLink>
            <LocalizedLink to="/kayit" className="hover:text-white">
              {t('landing.register')}
            </LocalizedLink>
          </div>
        </div>
      </footer>
    </div>
  )
}
