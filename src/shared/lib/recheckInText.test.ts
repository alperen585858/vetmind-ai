import { expect, it } from 'vitest'
import { recheckInText } from './recheckInText'

it.each([
  ['4 hafta sonra kontrol MR önerilir.', 4],
  ['Nodül izlendi. İki ay sonra kontrol BT önerilir.', 8],
  ['6 ay sonra takip tetkiki tavsiye edilir.', 26],
  ['10-14 gün sonra kontrol radyografi önerilir.', 1],
  ['3 ay içinde kontrol gerekir.', 12],
  ['Üç hafta sonra tetkikin tekrarı uygun olur.', 3],
  ['Repeat radiographs in 2-4 weeks are recommended.', 2],
  ['A 6-week follow-up is recommended.', 6],
  ['We recommend a recheck within three months.', 12],
])('%s', (text, weeks) => {
  expect(recheckInText(text)?.weeks).toBe(weeks)
})

it.each([
  'Operasyondan 4 hafta sonra yapılan kontrol tetkikidir.', // what this study is
  '4 hafta önceki tetkik ile karşılaştırıldı.',
  '4 hafta sonra kontrol gerekmez.',
  'No follow-up in 4 weeks is recommended.',
  '3 gün sonra kontrol önerilir.', // too soon for a reminder counted in weeks
  '4 hafta antibiyotik tedavisi önerilir. Kontrol randevusu verildi.',
  'Kontrol tetkiki önerilir.',
  '2 hafta sonra şikayet tekrarladı.',
  'Kontrol önerilir; lezyon 12 mm, 4 haftadır topallık.',
  '',
])('reads nothing into: %s', (text) => {
  expect(recheckInText(text)).toBeNull()
})

it('quotes the sentence as written', () => {
  expect(recheckInText('Kitle izlendi.\nİki hafta sonra kontrol önerilir. Teşekkürler.')?.sentence).toBe('İki hafta sonra kontrol önerilir.')
})

it('needs no recommending word under the heading "Recommendations"', () => {
  expect(recheckInText('1. Ağrı kontrolü\n2. 4 hafta sonra kontrol MR.')).toBeNull()
  expect(recheckInText('1. Ağrı kontrolü\n2. 4 hafta sonra kontrol MR.', true)?.weeks).toBe(4)
  expect(recheckInText('4 hafta sonra yapılan kontrol tetkiki ile karşılaştırılmalıdır.', true)).toBeNull()
  expect(recheckInText('4 hafta sonra kontrol gerekmez.', true)).toBeNull()
})
