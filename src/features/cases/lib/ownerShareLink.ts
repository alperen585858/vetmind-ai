import { localizePath } from '../../../i18n/paths'
import type { Locale } from '../../../i18n/types'

/** Public report link the vet passes on. The token sits in the `#` part, so it never reaches a server log. */
export function reportShareUrl(origin: string, token: string, locale: Locale): string {
  return `${origin.replace(/\/+$/, '')}${localizePath('/rapor-baglanti', locale)}#token=${encodeURIComponent(token)}`
}

/**
 * WhatsApp and mail links with a short prefilled text. The vet sends them; the product sends nothing.
 * The owner's address on the case, when it looks like one, is put in the mail's "to" field.
 */
export function shareTargets(
  url: string,
  message: string,
  subject: string,
  ownerEmail?: string,
): { whatsapp: string; mailto: string } {
  const text = `${message}\n${url}`
  const to = ownerEmail?.trim() ?? ''
  const recipient = /^[^\s@,;?&]+@[^\s@,;?&]+\.[^\s@,;?&]+$/.test(to) ? encodeURIComponent(to).replace(/%40/g, '@') : ''
  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(text)}`,
    mailto: `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`,
  }
}

/** The server sends unix seconds. */
export function shareExpiryIso(expiresAtSeconds: number): string {
  return new Date(expiresAtSeconds * 1000).toISOString()
}
