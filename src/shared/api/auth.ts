import { getBackendRefreshToken } from '../auth/session'
import { API_BASE, request } from './client'
import { fetchWithLimit, REQUEST_SILENCE_MS } from './timeLimit'

/** Issue #107: password was right, the account has 2FA on, so a code step follows. */
export type BackendMfaChallenge = {
  mfa_required: true
  mfa_token: string
  expires_in: number
  email: string
}

export type BackendLoginResult = BackendTokenResponse | BackendMfaChallenge

export function isMfaChallenge(res: BackendLoginResult): res is BackendMfaChallenge {
  return (res as BackendMfaChallenge).mfa_required === true
}

/** Backend login. Returns tokens, or a 2FA challenge for accounts with two-step sign-in. */
export async function backendLogin(email: string, password: string): Promise<BackendLoginResult> {
  return request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
}

/** Second sign-in step: authenticator code or a backup code (xxxxx-xxxxx). */
export async function backendMfaVerify(mfaToken: string, code: string): Promise<BackendTokenResponse> {
  return request('/auth/mfa/verify', { method: 'POST', body: JSON.stringify({ mfa_token: mfaToken, code }) })
}

export type BackendMfaStatus = {
  enabled: boolean
  backup_codes_left: number
  required_for_role: boolean
  demo_account: boolean
  setup_pending: boolean
  required_roles: string[]
}

export async function getMfaStatus(): Promise<BackendMfaStatus> {
  return request('/auth/mfa/status')
}

export async function startMfaSetup(): Promise<{ secret: string; otpauth_uri: string }> {
  return request('/auth/mfa/setup', { method: 'POST' })
}

/** Confirms setup. Returns backup codes (shown once) and a fresh token pair for this session. */
export async function enableMfa(code: string): Promise<{ backup_codes: string[]; session: BackendTokenResponse }> {
  return request('/auth/mfa/enable', { method: 'POST', body: JSON.stringify({ code }) })
}

export async function disableMfa(password: string, code: string): Promise<BackendTokenResponse> {
  return request('/auth/mfa/disable', { method: 'POST', body: JSON.stringify({ password, code }) })
}

export async function regenerateMfaBackupCodes(password: string, code: string): Promise<{ backup_codes: string[] }> {
  return request('/auth/mfa/backup-codes', { method: 'POST', body: JSON.stringify({ password, code }) })
}

export type BackendTokenResponse = {
  access_token: string
  refresh_token: string
  expires_in: number
  role: string
  email: string
  clinic_id?: string | null
  auth_enabled: boolean
  /** Issue #107: role requires 2FA and it is not set up; only setup is allowed. */
  mfa_setup_required?: boolean
  /** Signed in with a temporary password: only changing it is allowed. */
  password_change_required?: boolean
  /** Name to greet the user with (Settings display name, else the directory name). */
  display_name?: string | null
}

/**
 * Same answer for a new and an already registered address (issue #41): the backend emails
 * a verification link (or an "you already have an account" note) after responding.
 */
export type BackendRegisterResponse = {
  email: string
  status: 'verification_sent'
  detail: string
}

export async function backendRegister(payload: {
  email: string
  password: string
  /** A clinic owner signs up a NEW clinic (named by ``clinic_name``); the server makes its id. */
  role: 'vet' | 'clinic_owner'
  display_name?: string
  clinic_name?: string
}): Promise<BackendRegisterResponse> {
  return request('/auth/register', { method: 'POST', body: JSON.stringify(payload) })
}

export type BackendVerifyEmailResponse = {
  email: string
  status: 'verified'
  /** Self-registered vets still wait for an admin to activate them. */
  pending_approval: boolean
}

export async function backendVerifyEmail(token: string): Promise<BackendVerifyEmailResponse> {
  return request('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) })
}

/** Always 202 with the same body, whether or not the address has an unverified account. */
export async function backendResendVerification(email: string): Promise<void> {
  await request('/auth/verify-email/resend', { method: 'POST', body: JSON.stringify({ email }) })
}

export async function backendForgotPassword(email: string): Promise<void> {
  await request('/auth/password/forgot', { method: 'POST', body: JSON.stringify({ email }) })
}

export async function backendResetPassword(token: string, newPassword: string): Promise<void> {
  await request('/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ token, new_password: newPassword }),
  })
}

/** Change your own password. Other sessions end; the returned pair keeps this one signed in. */
export async function backendChangePassword(
  currentPassword: string,
  newPassword: string,
): Promise<BackendTokenResponse> {
  return request('/auth/password/change', {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  })
}

/** Revoke the stored refresh token on the backend. Never throws; call before clearing tokens. */
export async function backendLogout(): Promise<void> {
  const refreshToken = getBackendRefreshToken()
  if (!refreshToken) return
  try {
    await fetchWithLimit(`${API_BASE}/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    }, REQUEST_SILENCE_MS)
  } catch {
    /* offline: the refresh token simply expires */
  }
}

export async function backendAuthStatus(): Promise<{
  auth_enabled: boolean
  deployment_mode?: string
  tenant_isolation?: boolean
  encryption_at_rest?: string
  malware_scan_required?: boolean
  /** False: this installation has no mail server. */
  email_delivery?: boolean
}> {
  return request('/auth/status')
}

/** A radiologist's saved report text ("hazır metin"); ``section`` null = any section. */
export type ReportPhrase = {
  phrase_id: string
  title: string
  text: string
  section: import('../types').SectionKey | null
}

/** A radiologist's whole-report template; modality / region null = any study. */
export type ReportTemplate = {
  template_id: string
  name: string
  modality?: string | null
  region?: string | null
  sections: Partial<Record<import('../types').SectionKey, string>>
}

export type BackendUserSettings = {
  subject: string
  display_name: string
  org: string
  email_notifications: boolean
  push_notifications: boolean
  report_ready_alerts: boolean
  message_alerts: boolean
  compact_sidebar: boolean
  /** null until the user picks a language (client keeps its own locale). */
  language: 'tr' | 'en' | null
  /** Missing from older backends. */
  report_phrases?: ReportPhrase[]
  report_templates?: ReportTemplate[]
  updated_at: string
}

export type BackendUserSettingsUpdate = Partial<{
  display_name: string
  org: string
  email_notifications: boolean
  push_notifications: boolean
  report_ready_alerts: boolean
  message_alerts: boolean
  compact_sidebar: boolean
  language: 'tr' | 'en'
  /** Replaces the whole list. */
  report_phrases: Array<Omit<ReportPhrase, 'phrase_id'> & { phrase_id?: string }>
  /** Replaces the whole list. */
  report_templates: Array<Omit<ReportTemplate, 'template_id'> & { template_id?: string }>
}>

export async function getUserSettings(): Promise<BackendUserSettings> {
  return request('/settings/me')
}

export async function updateUserSettings(
  patch: BackendUserSettingsUpdate,
): Promise<BackendUserSettings> {
  return request('/settings/me', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}
