import { describe, expect, it } from 'vitest'
import type { BackendFinding, BackendTraceBatch, BackendTraceFinding, BackendTraceFrame } from '../../../shared/types'
import en from '../../../i18n/en.json'
import tr from '../../../i18n/tr.json'
import { findingFrame, findingText, frameTotals, sliceGroups } from './readingTrace'

const frame = (n: number, over: Partial<BackendTraceFrame> = {}): BackendTraceFrame => ({
  outcome: 'sent', image: n, series_instance_uid: '1', series_label: 'T2', instance_number: n * 10, frame_index: 0, ...over,
})
const finding = (over: Partial<BackendTraceFinding> = {}): BackendTraceFinding => ({
  finding_code: 'MASS', image: 2, slice_link: 'named', from_checklist: false, output_index: 0, ...over,
})
const batch = (frames: BackendTraceFrame[]): BackendTraceBatch => ({ number: 1, outcome: 'read', asked: 1, frames, findings: [] })

describe('reading trace', () => {
  it('groups slices by series and never mixes sent ones with the rest', () => {
    const b = batch([
      frame(1), frame(2, { frame_index: 3 }), frame(3, { outcome: 'held_text', image: null }),
      frame(4, { series_instance_uid: '2' }),
    ])
    expect(sliceGroups(b).map((g) => [g.series, g.outcome, g.slices])).toEqual([
      ['T2', 'sent', ['10', '20/4']], ['T2', 'held_text', ['30']], ['T2', 'sent', ['40']],
    ])
    expect(frameTotals([b])).toEqual({ sent: 3, planned: 4 })
  })
  it('finds the slice by its image label, not by its place in the list', () => {
    const b = batch([frame(1), frame(3), frame(2)])
    expect(findingFrame(b, finding())?.instance_number).toBe(20)
    expect(findingFrame(b, finding({ image: null, slice_link: 'unnamed' }))).toBeNull()
  })
  it('shows the words of the batch when merging changed them', () => {
    const output = [{ description: 'uzun metin' } as BackendFinding]
    expect(findingText(finding({ description: 'kisa' }), output)).toBe('kisa')
    expect(findingText(finding(), output)).toBe('uzun metin')
    expect(findingText(finding({ output_index: null }), output)).toBe('MASS')
  })
  it('has words for every state in both languages', () => {
    for (const dict of [tr, en]) {
      const t = dict.modelRuns.reading
      expect(Object.keys(t.batch).sort()).toEqual(['failed', 'no_images', 'not_sent', 'read'])
      expect(Object.keys(t.frame).sort()).toEqual(['held_text', 'not_sent', 'sent', 'unreadable'])
      expect(Object.keys(t.error).sort()).toEqual(['other', 'quota', 'timeout', 'unreadable_answer'])
      expect(Object.keys(t.link).sort()).toEqual(['unknown_image', 'unnamed'])
    }
  })
})
