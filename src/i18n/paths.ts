import { matchPath } from 'react-router-dom'
import type { Locale } from './types'

/**
 * Canonical app paths are Turkish. English segment aliases live here.
 * Dynamic IDs (case-…, UUIDs) pass through unchanged.
 */
const TR_TO_EN: Record<string, string> = {
  giris: 'login',
  kayit: 'register',
  'sifremi-unuttum': 'forgot-password',
  'sifre-sifirla': 'reset-password',
  'eposta-dogrula': 'verify-email',
  vakalar: 'cases',
  yeni: 'new',
  'dicom-yukle': 'dicom-upload',
  isleme: 'processing',
  inceleme: 'review',
  calisma: 'workspace',
  kuyruk: 'queue',
  'ai-tekrar': 'ai-resend',
  'ai-dersleri': 'ai-lessons',
  mesajlar: 'messages',
  sorular: 'questions',
  kullanicilar: 'users',
  radyologlarim: 'my-radiologists',
  ekibim: 'team',
  raporlar: 'reports',
  moduller: 'modules',
  'bilgi-tabani': 'knowledge-base',
  sistem: 'system',
  guvenlik: 'security',
  'ai-mimarisi': 'ai-architecture',
  'model-performansi': 'model-performance',
  ayarlar: 'settings',
  'rapor-baglanti': 'report-link',
  hastalar: 'patients',
}

const EN_TO_TR: Record<string, string> = Object.fromEntries(
  Object.entries(TR_TO_EN).map(([tr, en]) => [en, tr]),
)

function splitPath(pathname: string): { segments: string[]; search: string; hash: string } {
  const hashIdx = pathname.indexOf('#')
  const hash = hashIdx >= 0 ? pathname.slice(hashIdx) : ''
  const withoutHash = hashIdx >= 0 ? pathname.slice(0, hashIdx) : pathname
  const qIdx = withoutHash.indexOf('?')
  const search = qIdx >= 0 ? withoutHash.slice(qIdx) : ''
  const pathOnly = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
  const segments = pathOnly.split('/').filter(Boolean)
  return { segments, search, hash }
}

function mapSegments(segments: string[], table: Record<string, string>): string[] {
  return segments.map((seg) => table[seg] ?? seg)
}

/** Convert a path (TR or EN) into the path for the target locale. */
export function localizePath(path: string, locale: Locale): string {
  if (!path || path === '/') return path.startsWith('/') ? path : `/${path}`
  const absolute = path.startsWith('/') || path.startsWith('?') || path.startsWith('#')
  const { segments, search, hash } = splitPath(path)
  if (segments.length === 0) return `/${search}${hash}`

  // Normalize to TR first, then to target — works for either source locale.
  const canonical = mapSegments(segments, EN_TO_TR)
  const localized = locale === 'en' ? mapSegments(canonical, TR_TO_EN) : canonical
  const joined = `/${localized.join('/')}${search}${hash}`
  return absolute || path.startsWith('/') ? joined : joined.slice(1)
}

/** Always return the Turkish canonical path (for comparisons / dual-route keys). */
export function toCanonicalPath(path: string): string {
  return localizePath(path, 'tr')
}

/** Route path pairs for react-router registration (relative, no leading slash). */
export const APP_ROUTE_PAIRS: { tr: string; en: string }[] = [
  { tr: 'vakalar', en: 'cases' },
  { tr: 'vakalar/yeni', en: 'cases/new' },
  { tr: 'dicom-yukle', en: 'dicom-upload' },
  { tr: 'vakalar/:id', en: 'cases/:id' },
  { tr: 'vakalar/:id/isleme', en: 'cases/:id/processing' },
  { tr: 'vakalar/:id/inceleme', en: 'cases/:id/review' },
  { tr: 'vakalar/:id/calisma', en: 'cases/:id/workspace' },
  { tr: 'kuyruk', en: 'queue' },
  { tr: 'ai-tekrar', en: 'ai-resend' },
  { tr: 'ai-dersleri', en: 'ai-lessons' },
  { tr: 'mesajlar', en: 'messages' },
  { tr: 'mesajlar/:threadId', en: 'messages/:threadId' },
  { tr: 'kullanicilar', en: 'users' },
  { tr: 'radyologlarim', en: 'my-radiologists' },
  { tr: 'ekibim', en: 'team' },
  { tr: 'raporlar', en: 'reports' },
  { tr: 'raporlar/:id', en: 'reports/:id' },
  { tr: 'moduller', en: 'modules' },
  { tr: 'bilgi-tabani', en: 'knowledge-base' },
  { tr: 'sistem', en: 'system' },
  { tr: 'ai-mimarisi', en: 'ai-architecture' },
  { tr: 'model-performansi', en: 'model-performance' },
  { tr: 'ayarlar', en: 'settings' },
  { tr: 'guvenlik', en: 'security' },
  { tr: 'pacs', en: 'pacs' },
  { tr: 'hastalar', en: 'patients' },
  { tr: 'hastalar/:id', en: 'patients/:id' },
]

export const PUBLIC_ROUTE_PAIRS: { tr: string; en: string }[] = [
  { tr: '/giris', en: '/login' },
  { tr: '/kayit', en: '/register' },
  { tr: '/sifremi-unuttum', en: '/forgot-password' },
  { tr: '/sifre-sifirla', en: '/reset-password' },
  { tr: '/eposta-dogrula', en: '/verify-email' },
  { tr: '/rapor-baglanti', en: '/report-link' },
]

/** True if ``pathname`` is one of the app's routes (TR or EN), e.g. "/vakalar/case-1". */
export function isKnownAppPath(pathname: string): boolean {
  const clean = pathname.split(/[?#]/)[0] || '/'
  if (clean === '/') return true
  const patterns = [
    ...APP_ROUTE_PAIRS.flatMap((p) => [`/${p.tr}`, `/${p.en}`]),
    ...PUBLIC_ROUTE_PAIRS.flatMap((p) => [p.tr, p.en]),
  ]
  return patterns.some((pattern) => matchPath({ path: pattern, end: true }, clean) !== null)
}
