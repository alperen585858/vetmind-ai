import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { previewErrorText } from './previewErrorText'

// Every message the reader can give, with its values filled in, so a new one cannot be forgotten.
const source = readFileSync('src/shared/lib/dicomPreview.ts', 'utf8')
const messages = [...source.matchAll(/(?:new Error\(|fail\(|err\.message : )\s*(?:'([^']+)'|`([^`]+)`)/g)].map((m) =>
  (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, '16'),
)
const fallbacks = [...source.matchAll(/err\.message : '([^']+)'/g)].map((m) => m[1])
const all = [...new Set([...messages, ...fallbacks])]

it('finds the messages of the reader', () => {
  expect(all.length).toBeGreaterThanOrEqual(15)
})

it.each(all)('"%s" has an English text and stays as it is in Turkish', (message) => {
  expect(previewErrorText(message, 'tr')).toBe(message)
  const english = previewErrorText(message, 'en')
  expect(english).not.toBe(message)
  expect(english).not.toMatch(/[çğışöüÇĞİŞÖÜ]/)
})

it('keeps the values and shows an unknown message as it came', () => {
  expect(previewErrorText('PixelData eksik: 512 bayt gerekirken 100 bayt var (dosya kesilmiş olabilir)', 'en')).toBe(
    'PixelData is incomplete: 512 bytes needed, 100 bytes found (the file may be cut off)',
  )
  expect(previewErrorText('something else', 'en')).toBe('something else')
})
