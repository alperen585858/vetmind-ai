import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { lazy, Suspense, useState } from 'react'
import { useApp } from './shared/shell/AppContext'
import { useLocale } from './shared/shell/LocaleContext'
import { Layout } from './shared/shell/Layout'
import { LocalePathSync } from './shared/shell/LocalePathSync'
import { Toasts } from './shared/ui/Toasts'
import { isKnownAppPath, localizePath } from './i18n/paths'
import { lazyPage } from './shared/shell/lazyPage'
import { PageLoader } from './shared/ui/PageLoader'
import { safeInternalPath } from './shared/lib/safePath'
import { publicAuthRoutes, settingsRoutes, signedInResetRoutes } from './features/auth/routes'
import { caseRoutes } from './features/cases/routes'
import { dicomRoutes } from './features/dicom/routes'
import { analysisRoutes } from './features/analysis/routes'
import { expertRoutes } from './features/expert/routes'
import { publicReportLinkRoutes, reportRoutes } from './features/reports/routes'
import { messagingRoutes } from './features/messaging/routes'
import { questionRoutes } from './features/questions/routes'
import { ragAdminRoutes } from './features/rag-admin/routes'
import { adminRoutes } from './features/admin/routes'
import { pacsRoutes } from './features/pacs/routes'
import { patientRoutes } from './features/patients/routes'
import { NotificationBell } from './features/messaging/NotificationBell'
import { AnalysisTaskBridge, AnalysisTasksIndicator } from './features/analysis/AnalysisTaskWidgets'
import { passwordChangeRequired } from './shared/auth/session'

const ForcePasswordChange = lazy(() => import('./features/auth/ForcePasswordChange'))
const NotFound = lazyPage(() => import('./shared/shell/NotFound'))
const Landing = lazyPage(() => import('./shared/shell/Landing'))
const Dashboard = lazyPage(() => import('./app/Dashboard'))
const SourcePanel = lazyPage(() => import('./features/rag-admin/SourcePanel').then((m) => ({ default: m.SourcePanel })))

/** Signed out: known app URLs go to login with a safe return path; unknown URLs get a 404. */
function PublicFallback() {
  const { pathname, search } = useLocation()
  const { locale } = useLocale()
  if (!isKnownAppPath(pathname)) return <NotFound variant="public" />
  const next = safeInternalPath(`${pathname}${search}`)
  const login = localizePath('/giris', locale)
  const to = next && next !== '/' ? `${login}?next=${encodeURIComponent(next)}` : login
  return <Navigate to={to} replace />
}

/** Signed in: login/register links (known but public) go to the dashboard; unknown URLs get a 404. */
function AppFallback() {
  const { pathname } = useLocation()
  return isKnownAppPath(pathname) ? <Navigate to="/" replace /> : <NotFound variant="app" />
}

export default function App() {
  const { role } = useApp()
  // Re-read the access token after the temporary password is replaced.
  const [, setPasswordChanged] = useState(0)
  const mustChangePassword = Boolean(role) && passwordChangeRequired()
  return (
    <>
      <LocalePathSync />
      {mustChangePassword ? (
        <Suspense fallback={<PageLoader fullScreen />}>
          <ForcePasswordChange onDone={() => setPasswordChanged((n) => n + 1)} />
        </Suspense>
      ) : !role ? (
        <Suspense fallback={<PageLoader fullScreen />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            {publicAuthRoutes}
            {publicReportLinkRoutes}
            <Route path="*" element={<PublicFallback />} />
          </Routes>
        </Suspense>
      ) : (
        <Suspense fallback={<PageLoader fullScreen />}>
          <Routes>
            {signedInResetRoutes}
            {publicReportLinkRoutes}
            <Route
              element={
                <Layout
                  notificationSlot={
                    <>
                      <AnalysisTaskBridge />
                      <AnalysisTasksIndicator />
                      <NotificationBell />
                    </>
                  }
                  sourcePanel={
                    // Mounted with the layout, not on the first click: a failed chunk reloads the page.
                    <Suspense fallback={null}>
                      <SourcePanel />
                    </Suspense>
                  }
                />
              }
            >
              <Route index element={<Dashboard />} />
              {caseRoutes}
              {pacsRoutes}
              {patientRoutes}
              {dicomRoutes}
              {analysisRoutes}
              {expertRoutes}
              {questionRoutes}
              {messagingRoutes}
              {reportRoutes}
              {ragAdminRoutes}
              {adminRoutes}
              {settingsRoutes}
              <Route path="giris" element={<Navigate to="/" replace />} />
              <Route path="login" element={<Navigate to="/" replace />} />
              <Route path="kayit" element={<Navigate to="/" replace />} />
              <Route path="register" element={<Navigate to="/" replace />} />
              <Route path="*" element={<AppFallback />} />
            </Route>
          </Routes>
        </Suspense>
      )}
      <Toasts />
    </>
  )
}
