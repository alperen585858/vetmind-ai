import { describe, expect, it } from 'vitest'
import { reportShareUrl, shareExpiryIso, shareTargets } from './ownerShareLink'

describe('owner share link', () => {
  it('builds the localized public path with the token in the hash', () => {
    expect(reportShareUrl('https://app.example.com/', 'abc_DEF-123', 'tr')).toBe(
      'https://app.example.com/rapor-baglanti#token=abc_DEF-123',
    )
    expect(reportShareUrl('https://app.example.com', 'abc_DEF-123', 'en')).toBe(
      'https://app.example.com/report-link#token=abc_DEF-123',
    )
  })

  it('encodes text for WhatsApp and mailto', () => {
    const url = reportShareUrl('https://app.example.com', 'tok', 'tr')
    const { whatsapp, mailto } = shareTargets(url, 'Merhaba & selam', 'Rapor')
    expect(whatsapp.startsWith('https://wa.me/?text=')).toBe(true)
    expect(decodeURIComponent(whatsapp.split('text=')[1])).toBe(`Merhaba & selam\n${url}`)
    expect(mailto.startsWith('mailto:?subject=Rapor&body=')).toBe(true)
    expect(decodeURIComponent(mailto.split('body=')[1])).toContain(url)
  })

  it('turns unix seconds into an ISO time', () => {
    expect(shareExpiryIso(1_700_000_000)).toBe('2023-11-14T22:13:20.000Z')
  })
})
