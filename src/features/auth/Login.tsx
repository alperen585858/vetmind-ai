import { startTransition, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { ArrowRight, Lock, Mail } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import {
  AuthHero,
  AuthPageShell,
  authLightButtonClass,
  authLightCardClass,
  authLightInputClass,
} from '../../shared/ui/AuthPageShell'
import {
  backendAccountSession,
  listDemoCredentials,
  postLoginPath,
  setBackendTokens,
  setProtectedTokenMode,
  type DemoSession,
} from '../../shared/auth/session'
import { DESIGN_PREVIEW, resolveDesignSignIn } from '../../shared/design/designPreview'
import { presentApiError, userErrorMessage } from '../../shared/lib/apiErrors'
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
    const session: DemoSession = backendAccountSession(
      tokenRes.email,
      tokenRes.role,
      tokenRes.display_name,
      resolveDesignSignIn(email, !lockedMode).design,
    )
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
      const demoMode = !status.auth_enabled && status.deployment_mode === 'demo'
      const res = await backendLogin(resolveDesignSignIn(email, demoMode).email, password)
      if (isMfaChallenge(res)) {
        setChallenge(res)
        return
      }
      finishSignIn(res)
    } catch (err) {
      setError(err instanceof BackendUnavailableError ? presentApiError(err, t).message : userErrorMessage(err, t) || t('auth.loginFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthPageShell
      current="login"
      hero={
        <AuthHero
          eyebrow={t('auth.loginEyebrow')}
          title={
            <>
              {t('auth.loginHero')}
              <span className="text-sky-600">{t('auth.loginHeroAccent')}</span>
              {t('auth.loginHeroRest')}
            </>
          }
          body={t('auth.loginBody')}
          points={[t('auth.loginBullet1'), t('auth.loginBullet2')]}
        />
      }
    >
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
              className={authLightCardClass}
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
                    className={authLightInputClass}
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
                    className={authLightInputClass}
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
                className={`mt-5 w-full ${authLightButtonClass}`}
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
                {lockedMode ? null : (
                  <li>
                    <button
                      type="button"
                      className="text-left transition hover:text-sky-700"
                      onClick={() => {
                        setEmail(DESIGN_PREVIEW.email)
                        setPassword('demo1234')
                      }}
                    >
                      {DESIGN_PREVIEW.email} · {t('auth.demoNewDesign')}
                    </button>
                  </li>
                )}
              </ul>
            </div>
    </AuthPageShell>
  )
}
