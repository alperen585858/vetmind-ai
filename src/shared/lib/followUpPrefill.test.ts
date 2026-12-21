import { describe, expect, it } from 'vitest'
import tr from '../../i18n/tr.json'
import { followUpComplaint, readFollowUpPrefill } from './followUpPrefill'

const t = (key: string, vars?: Record<string, string | number>) => {
  const raw = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], tr) as string
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))
}

describe('follow-up prefill', () => {
  it('reads only a well-formed state', () => {
    expect(readFollowUpPrefill(null)).toBeNull()
    expect(readFollowUpPrefill({ other: 1 })).toBeNull()
    expect(readFollowUpPrefill({ followUpOf: '  ' })).toBeNull()
    expect(readFollowUpPrefill({ followUpOf: 'VM-0042', followUpReason: '  ' })).toEqual({ followUpOf: 'VM-0042' })
    expect(readFollowUpPrefill({ followUpOf: 'VM-0042', followUpReason: 'Nodül takibi' })).toEqual({
      followUpOf: 'VM-0042',
      followUpReason: 'Nodül takibi',
    })
  })

  it('writes the earlier case and the reason into the complaint', () => {
    expect(followUpComplaint({ followUpOf: 'VM-0042', followUpReason: 'Nodül takibi' }, t)).toContain('VM-0042')
    expect(followUpComplaint({ followUpOf: 'VM-0042', followUpReason: 'Nodül takibi' }, t)).toContain('Nodül takibi')
    expect(followUpComplaint({ followUpOf: 'VM-0042' }, t)).toContain('VM-0042')
  })
})
