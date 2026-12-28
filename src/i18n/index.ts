import type { Locale } from './types'
import trCore from 'virtual:i18n/tr-core'

type Dict = Record<string, unknown>

// Turkish is the default locale and the fallback for missing keys. Its core sections (shell,
// sign-in, errors: coreSections.json) ship in the entry bundle; the rest of the catalog is one
// chunk requested right away and awaited by every lazy page (shared/shell/lazyPage.ts), so a
// page never shows a key name (#344). English (~33 KB gzip) is loaded on demand.
const catalogs: Partial<Record<Locale, Dict>> = { tr: { ...trCore } }
let enLoading: Promise<void> | null = null
let trRestLoading: Promise<void> | null = null

/** The Turkish sections outside the entry; started at start-up, safe to call again. */
export function loadTranslations(): Promise<void> {
  trRestLoading ??= import('virtual:i18n/tr-rest').then(
    (mod) => {
      Object.assign(catalogs.tr as Dict, mod.default as Dict)
    },
    (err) => {
      trRestLoading = null // a later page load retries
      throw err
    },
  )
  return trRestLoading
}

if (typeof window !== 'undefined') void loadTranslations().catch(() => undefined)

/** True when ``locale``'s catalog is in memory (Turkish always is). */
export function isLocaleLoaded(locale: Locale): boolean {
  return catalogs[locale] != null
}

/** Load a locale's catalog (no-op if already loaded). Until it resolves, texts fall back to Turkish. */
export function loadLocale(locale: Locale): Promise<void> {
  if (isLocaleLoaded(locale)) return Promise.resolve()
  enLoading ??= import('./en.json').then(
    (mod) => {
      catalogs.en = mod.default as Dict
    },
    (err) => {
      enLoading = null // allow a retry (e.g. a flaky network)
      throw err
    },
  )
  return enLoading
}

function lookup(dict: Dict | undefined, path: string): string | undefined {
  const parts = path.split('.')
  let cur: unknown = dict
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Dict)[p]
  }
  return typeof cur === 'string' ? cur : undefined
}

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string

export function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  // English singular: "{count} reports are late" has a "…_one" twin used when count is 1.
  const one = params && Number(params.count) === 1 ? lookup(catalogs[locale], `${key}_one`) : undefined
  let text = one ?? lookup(catalogs[locale], key) ?? lookup(catalogs.tr, key)
  if (text == null) {
    if (import.meta.env.DEV) {
      console.warn(`[i18n] missing key: ${key}`)
    }
    return key
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), () => String(v))
    }
  }
  return text
}

export function createTranslator(locale: Locale): TranslateFn {
  return (key, params) => translate(locale, key, params)
}

