import { startTransition, useEffect, useRef, useState } from 'react'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { Bell, Loader2, LogOut, Monitor, Save, Settings as SettingsIcon, UserRound } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { PageHeader } from '../../shared/ui/PageHeader'
import { Card, CardHeader } from '../../shared/ui/Card'
import { Button } from '../../shared/ui/Button'
import { ChangePasswordCard } from './ChangePasswordCard'
import { MfaCard } from './MfaCard'
import { OwnLeaveCard } from './OwnLeaveCard'
import { ROLE_BADGE } from '../../shared/shell/Topbar'
import { usesTrialName } from '../../shared/design/designPreview'
import { isLocale } from '../../i18n/types'
import {
  BackendTimeoutError,
  BackendUnavailableError,
  getUserSettings,
  updateUserSettings,
  type BackendUserSettings,
} from '../../shared/api'
import { usePageParts } from '../../shared/shell/PageParts'

const COLLAPSE_KEY = 'vetmind.sidebar.collapsed'

function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
  disabled?: boolean
}) {
  return (
    <label className={`flex items-start justify-between gap-4 rounded-xl px-1 py-2 ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50'}`}>
      <span>
        <span className="block text-sm font-medium text-navy-900">{label}</span>
        {hint ? <span className="mt-0.5 block text-xs text-slate-500">{hint}</span> : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition ${
          checked ? 'bg-teal-600' : 'bg-slate-300'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </label>
  )
}

function applySidebarPref(compact: boolean) {
  try {
    localStorage.setItem(COLLAPSE_KEY, compact ? '1' : '0')
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event('vetmind-sidebar-collapse'))
}

export default function Settings() {
  const { ClinicStaffCard, PacsConnectionCard } = usePageParts()
  const { role, user, session, signOut, pushToast, applyUserProfile } = useApp()
  const trialName = usesTrialName(session?.design, role)
  const { t, locale, setLocale, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
  const [settings, setSettings] = useState<BackendUserSettings | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [org, setOrg] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  // Changed since the last save was sent: an answer from the server must not replace it.
  const unsent = useRef(false)
  const saveRunning = useRef(false)
  const markChanged = () => {
    unsent.current = true
    setDirty(true)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void getUserSettings()
      .then((s) => {
        if (cancelled || unsent.current) return
        setSettings(s)
        setDisplayName((trialName ? '' : s.display_name) || user?.name || '')
        setOrg(s.org || user?.org || '')
        applySidebarPref(s.compact_sidebar)
        setDirty(false)
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError(
          err instanceof BackendUnavailableError && !(err instanceof BackendTimeoutError)
            ? t('settings.backendDown')
            : err instanceof Error
              ? err.message
              : t('settings.loadFailed'),
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user?.name, user?.org, trialName, t])

  // The language can also be picked in the top bar. The next save must not send the one before.
  useEffect(() => {
    setSettings((now) => now && { ...now, language: locale })
    if (saveRunning.current) markChanged()
  }, [locale])

  const setBool = (key: keyof BackendUserSettings, value: boolean) => {
    if (!settings) return
    setSettings({ ...settings, [key]: value })
    markChanged()
  }

  const save = async () => {
    if (!settings) return
    setSaving(true)
    unsent.current = false
    saveRunning.current = true
    try {
      const saved = await updateUserSettings({
        display_name: trialName ? settings.display_name : displayName.trim(),
        org: org.trim(),
        email_notifications: settings.email_notifications,
        push_notifications: settings.push_notifications,
        report_ready_alerts: settings.report_ready_alerts,
        message_alerts: settings.message_alerts,
        compact_sidebar: settings.compact_sidebar,
        language: settings.language ?? locale,
      })
      applyUserProfile({
        displayName: (trialName ? '' : saved.display_name.trim()) || user?.name || '',
        org: saved.org,
      })
      applySidebarPref(saved.compact_sidebar)
      if (!unsent.current) {
        setSettings(saved)
        if (!trialName) setDisplayName(saved.display_name)
        setOrg(saved.org)
        if (isLocale(saved.language)) {
          setLocale(saved.language)
        }
        setDirty(false)
      }
      pushToast({ tone: 'success', title: t('settings.saved'), body: t('settings.savedBody') })
    } catch (err) {
      unsent.current = true
      pushToast({
        tone: 'error',
        title: t('settings.saveFailed'),
        body: err instanceof Error ? err.message : t('common.error'),
      })
    } finally {
      saveRunning.current = false
      setSaving(false)
    }
  }

  if (!role || !user) return null

  return (
    <>
      <PageHeader
        title={t('settings.title')}
        subtitle={t('settings.subtitle')}
        crumbs={[{ label: t('nav.dashboard'), to: '/' }, { label: t('settings.title') }]}
        actions={
          <Button
            icon={saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            onClick={() => void save()}
            disabled={!settings || saving || loading || !dirty}
          >
            {t('common.save')}
          </Button>
        }
      />

      {loadError && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          {loadError}
        </div>
      )}

      {loading ? (
        <Card className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin" /> {t('common.loading')}
        </Card>
      ) : settings ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="p-5">
            <CardHeader title={t('settings.profile')} icon={<UserRound className="h-5 w-5" />} />
            <div className="mt-4 flex items-center gap-4">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-400 to-teal-700 text-lg font-bold text-white shadow-md ring-4 ring-teal-100">
                {user.initials}
              </div>
              <div>
                <p className="font-semibold text-navy-900">{displayName || user.name}</p>
                <p className="text-sm text-slate-500">{user.title}</p>
                <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${ROLE_BADGE[role]}`}>
                  {t(`roles.${role}`)}
                </span>
              </div>
            </div>
            <div className="mt-5 space-y-3">
              <label className="block">
                <span className="label">{t('settings.displayName')}</span>
                <input
                  className="input mt-1"
                  value={displayName}
                  readOnly={trialName}
                  onChange={(e) => {
                    setDisplayName(e.target.value)
                    markChanged()
                  }}
                />
              </label>
              <label className="block">
                <span className="label">{t('settings.org')}</span>
                <input
                  className="input mt-1"
                  value={org}
                  placeholder={t('common.optional')}
                  onChange={(e) => {
                    setOrg(e.target.value)
                    markChanged()
                  }}
                />
              </label>
              <label className="block">
                <span className="label">{t('settings.account')} (subject)</span>
                <input className="input mt-1 bg-slate-50 font-mono text-xs" value={settings.subject} readOnly />
              </label>
            </div>
          </Card>

          <Card className="p-5">
            <CardHeader title={t('settings.notifications')} icon={<Bell className="h-5 w-5" />} />
            <div className="mt-3 divide-y divide-slate-100">
              <Toggle
                checked={settings.email_notifications}
                onChange={(v) => setBool('email_notifications', v)}
                label={t('settings.emailNotif')}
                hint={t('settings.emailNotifHint')}
              />
              {/* No browser push exists yet: the stored push_notifications flag stays, the switch is hidden. */}
              <Toggle
                checked={settings.report_ready_alerts}
                onChange={(v) => setBool('report_ready_alerts', v)}
                label={t('settings.reportReady')}
                hint={t('settings.reportReadyHint')}
              />
              <Toggle
                checked={settings.message_alerts}
                onChange={(v) => setBool('message_alerts', v)}
                label={t('settings.messageAlerts')}
                hint={t('settings.messageAlertsHint')}
              />
            </div>
          </Card>

          <Card className="p-5">
            <CardHeader title={t('settings.interface')} icon={<Monitor className="h-5 w-5" />} />
            <div className="mt-3 space-y-3">
              <Toggle
                checked={settings.compact_sidebar}
                onChange={(v) => setBool('compact_sidebar', v)}
                label={t('settings.compactSidebar')}
                hint={t('settings.compactSidebarHint')}
              />
              <label className="block">
                <span className="label">{t('settings.language')}</span>
                <select
                  className="input mt-1"
                  value={settings.language ?? locale}
                  onChange={(e) => {
                    const lang = e.target.value
                    if (!isLocale(lang)) return
                    setLocale(lang)
                    setSettings({ ...settings, language: lang })
                    markChanged()
                  }}
                >
                  <option value="tr">{t('common.turkish')}</option>
                  <option value="en">{t('common.english')}</option>
                </select>
              </label>
              {settings.updated_at && (
                <p className="text-[11px] text-slate-400">
                  {t('settings.lastUpdated', {
                    date: new Date(settings.updated_at).toLocaleString(intlLocale),
                  })}
                </p>
              )}
            </div>
          </Card>

          {role === 'clinic_owner' ? <ClinicStaffCard /> : null}

          {role === 'expert' ? <OwnLeaveCard /> : null}

          {role === 'clinic_owner' || role === 'admin' ? <PacsConnectionCard /> : null}

          <ChangePasswordCard />

          <MfaCard />

          <Card className="p-5">
            <CardHeader title={t('settings.account')} icon={<SettingsIcon className="h-5 w-5" />} />
            <p className="mt-2 text-sm text-slate-600">{t('nav.accountHint')}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                variant="danger"
                icon={<LogOut className="h-4 w-4" />}
                onClick={() => {
                  // Router navigations run as transitions; sign out in the same one so the
                  // signed-out tree never renders /ayarlar (that would redirect to /giris?next=…).
                  startTransition(() => {
                    nav('/giris')
                    signOut()
                  })
                  pushToast({ tone: 'info', title: t('common.info'), body: t('nav.signOut') })
                }}
              >
                {t('nav.signOut')}
              </Button>
              <Button variant="secondary" onClick={() => void save()} disabled={!dirty || saving}>
                {t('settings.saveChanges')}
              </Button>
            </div>
          </Card>
        </div>
      ) : (
        // Issue #107: a setup-only session (role requires 2FA) must still reach the 2FA card.
        <div className="grid gap-5 lg:grid-cols-2">
          <MfaCard />
        </div>
      )}
    </>
  )
}
