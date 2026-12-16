import { describe, expect, it } from 'vitest'
import { createTranslator } from '../../i18n'
import { usualTimeText } from './CaseStatusCard'

describe('usualTimeText', () => {
  const t = createTranslator('tr')
  it('gives both figures, and one when they are the same', () => {
    expect(usualTimeText({ reports: 12, usual_hours: 4, most_hours: 8 }, t)).toBe(
      'Benzer raporlar genelde 4 saatte, çoğu 8 saat içinde hazır oldu.',
    )
    expect(usualTimeText({ reports: 12, usual_hours: 4, most_hours: 4 }, t)).toBe('Benzer raporların çoğu 4 saat içinde hazır oldu.')
  })
})
