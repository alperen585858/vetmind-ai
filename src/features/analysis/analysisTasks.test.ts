import { describe, expect, it } from 'vitest'
import { formatMegabytes, hasUploadInFlight, taskPath, taskProgress, uploadFraction, uploadingProgress, type AnalysisTask } from './analysisTasks'

const base: AnalysisTask = {
  key: 'pending-abc',
  pendingId: 'pending-abc',
  patientName: 'Pax',
  phase: 'uploading',
  startedAt: 1_000,
  estimatedMs: 60_000,
}

describe('analysis tasks', () => {
  it('links to the pending page until the case exists, then to the case', () => {
    expect(taskPath(base)).toBe('/vakalar/pending-abc/isleme')
    expect(taskPath({ ...base, caseId: 'case-1', phase: 'analyzing' })).toBe('/vakalar/case-1/isleme')
  })

  it('shows early progress while uploading and queuing, never 100 before done', () => {
    expect(taskProgress(base, 1_000)).toBeGreaterThan(0)
    expect(taskProgress(base, 60_000)).toBeLessThanOrEqual(18)
    expect(taskProgress({ ...base, phase: 'queuing' }, 60_000)).toBeLessThanOrEqual(28)
    const running = { ...base, phase: 'analyzing' as const, jobStatus: 'running', backendPct: 40 }
    expect(taskProgress(running, 2_000)).toBeGreaterThanOrEqual(40)
    expect(taskProgress(running, 10_000_000)).toBeLessThan(100)
    expect(taskProgress({ ...base, phase: 'completed' })).toBe(100)
  })
})

describe('upload progress', () => {
  it('follows real bytes once the browser reports them', () => {
    const half = { ...base, uploadedBytes: 50, uploadTotalBytes: 100 }
    expect(uploadFraction(half)).toBe(0.5)
    expect(taskProgress(half, 1_000)).toBe(11)
    // Real bytes win over the clock: a slow upload does not race ahead.
    expect(taskProgress({ ...base, uploadedBytes: 0, uploadTotalBytes: 100 }, 600_000)).toBe(4)
    expect(taskProgress({ ...base, uploadedBytes: 100, uploadTotalBytes: 100 }, 1_000)).toBe(18)
  })

  it('falls back to the time-based guess when nothing was reported', () => {
    expect(uploadFraction(base)).toBeNull()
    expect(uploadingProgress(undefined, 0, 4_000)).toBe(uploadingProgress(base, 0, 4_000))
  })

  it('formats sizes for the upload line', () => {
    expect(formatMegabytes(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(formatMegabytes(123.4 * 1024 * 1024)).toBe('123 MB')
  })
})

it('only an upload still in flight keeps the page from closing silently', () => {
  expect(hasUploadInFlight([{ phase: 'uploading' }, { phase: 'analyzing' }])).toBe(true)
  expect(hasUploadInFlight([{ phase: 'queuing' }, { phase: 'analyzing' }, { phase: 'completed' }])).toBe(false)
  expect(hasUploadInFlight([])).toBe(false)
})
