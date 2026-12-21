import { describe, expect, it } from 'vitest'
import { openSeriousCount, openSeriousWarnings } from './GroundingWarnings'
import { warningCheck } from '../lib/grounding'

const SIDE = 'Consistency: impression says right ("Sağ lobda kitle [F1].") but the cited finding is on the left side — verify.'
const SIZE = 'Consistency: findings gives a size of 2 cm ("2 cm kitle [F1].") that no finding measures (findings: 12 x 8 mm) — verify.'
const UNCITED = 'Grounding: 1 uncited statement(s) in impression: "Ödem olası.".'

describe('serious warnings and admin-demoted checks', () => {
  it('names the check behind a warning like the backend does', () => {
    expect(warningCheck(SIDE)).toBe('side')
    expect(warningCheck(SIZE)).toBe('size')
    expect(warningCheck(UNCITED)).toBe('uncited')
    expect(warningCheck("Image check: finding F2 says left but its marked region is on the patient's right side")).toBe('image_side')
    expect(warningCheck('Yapısal doğrulama klinik doğruluğu kanıtlamaz.')).toBeNull()
  })

  it('counts serious warnings, minus those marked wrong and checks demoted to minor', () => {
    const warnings = [SIDE, SIZE, UNCITED]
    expect(openSeriousCount(warnings)).toBe(2)
    expect(openSeriousCount(warnings, [{ warning: SIDE, verdict: 'wrong' }])).toBe(1)
    expect(openSeriousCount(warnings, [], new Set(['size']))).toBe(1)
    expect(openSeriousCount(warnings, [{ warning: SIDE, verdict: 'wrong' }], new Set(['size']))).toBe(0)
  })

  it('lists the open serious warnings as written, for the approval to record', () => {
    expect(openSeriousWarnings([SIDE, SIZE, UNCITED], [{ warning: SIZE, verdict: 'wrong' }])).toEqual([SIDE])
    expect(openSeriousWarnings(null)).toEqual([])
  })
})
