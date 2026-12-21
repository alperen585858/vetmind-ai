import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../shared/api/client'
import { loadCaseStudy, type CaseStudyDeps } from './caseStudy'
import { loadAuthoritativeCaseStudy } from './caseStudyAuthority'

const file = (name: string) => new File([new Uint8Array([1])], name, { type: 'application/dicom' })

function deps(overrides: Partial<CaseStudyDeps> = {}): CaseStudyDeps {
  return {
    loadCached: vi.fn(async () => null),
    fetchBackend: vi.fn(async () => []),
    fetchDemo: vi.fn(async () => [file('demo.dcm')]),
    cache: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('loadAuthoritativeCaseStudy', () => {
  it('prefers current backend bytes over a cached upload', async () => {
    const backend = [file('new.dcm')]
    const d = deps({ loadCached: vi.fn(async () => [file('old.dcm')]), fetchBackend: vi.fn(async () => backend) })
    const out = await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)
    expect(out).toEqual({ kind: 'backend', files: backend })
    expect(d.loadCached).not.toHaveBeenCalled()
  })

  it('does not show cached bytes when the backend has no files', async () => {
    const d = deps({ loadCached: vi.fn(async () => [file('old.dcm')]) })
    expect(await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)).toEqual({ kind: 'none', files: [] })
    expect(d.loadCached).not.toHaveBeenCalled()
  })

  it.each([400, 401, 403, 404, 422])('does not fall back to cache or demo on HTTP %s', async (status) => {
    const d = deps({
      loadCached: vi.fn(async () => [file('cached.dcm')]),
      fetchBackend: vi.fn(async () => { throw new ApiError({ status, message: 'unavailable' }) }),
    })
    await expect(loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true, demoKind: 'thorax_xr' }, d)).rejects.toThrow('unavailable')
    expect(d.loadCached).not.toHaveBeenCalled()
    expect(d.fetchDemo).not.toHaveBeenCalled()
  })

  it.each([408, 429, 503])('labels cached fallback after transient HTTP %s', async status => {
    const cached = [file('cached.dcm')]
    const d = deps({ loadCached: vi.fn(async () => cached), fetchBackend: vi.fn(async () => { throw new ApiError({ status, message: 'temporary' }) }) })
    expect(await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)).toEqual({ kind: 'cached', files: cached, warning: 'temporary' })
    expect(d.cache).not.toHaveBeenCalled()
  })

  it('never reads the cache or a fixture after a cancelled request', async () => {
    const controller = new AbortController()
    const d = deps({ fetchBackend: vi.fn(async () => { controller.abort(); throw new Error('cancelled') }) })
    await expect(loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true, demoKind: 'thorax_xr', signal: controller.signal }, d)).rejects.toThrow()
    expect(d.loadCached).not.toHaveBeenCalled()
    expect(d.fetchDemo).not.toHaveBeenCalled()
  })

  it('caches only the backend copy of the case study', async () => {
    const backend = [file('b1.dcm'), file('b2.dcm')]
    const d = deps({ fetchBackend: vi.fn(async () => backend) })
    const out = await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)
    expect(out).toEqual({ kind: 'backend', files: backend })
    expect(d.cache).toHaveBeenCalledWith('case-1', backend)
  })

  it('never fetches demo images for a case that was not created from one', async () => {
    const d = deps()
    const out = await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)
    expect(out.kind).toBe('none')
    expect(d.fetchDemo).not.toHaveBeenCalled()
    expect(d.cache).not.toHaveBeenCalled()
  })

  it('throws a backend failure so the viewer can offer a retry', async () => {
    const d = deps({ fetchBackend: vi.fn(async () => { throw new Error('down') }) })
    await expect(loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true }, d)).rejects.toThrow('down')
    expect(d.fetchDemo).not.toHaveBeenCalled()
  })

  it('shows the fixture a demo case was created from, without caching it', async () => {
    const d = deps({ fetchBackend: vi.fn(async () => { throw new Error('down') }) })
    const out = await loadAuthoritativeCaseStudy({ caseKey: 'case-1', onBackend: true, demoKind: 'thorax_xr' }, d)
    expect(out.kind).toBe('demoCase')
    expect(d.fetchDemo).toHaveBeenCalledWith('thorax_xr', 1)
    expect(d.cache).not.toHaveBeenCalled()
  })

  it('skips the backend for a case that only exists in this browser', async () => {
    const local = [file('local.dcm')]
    const d = deps({ loadCached: vi.fn(async () => local) })
    expect(await loadAuthoritativeCaseStudy({ caseKey: 'local-1', onBackend: false }, d)).toEqual({ kind: 'cached', files: local })
    expect(d.fetchBackend).not.toHaveBeenCalled()
  })
  it('keeps the existing demo fixture resolver as the single source of slice count', async () => {
    const original = deps()
    const online = deps()
    const input = { caseKey: 'case-demo', onBackend: false, demoKind: 'brain_mri' as const }
    await loadCaseStudy(input, original)
    await loadAuthoritativeCaseStudy({ ...input, onBackend: true }, online)
    expect(online.fetchDemo).toHaveBeenCalledWith(...vi.mocked(original.fetchDemo).mock.calls[0])
    expect(online.fetchBackend).toHaveBeenCalledTimes(1)
    expect(online.loadCached).not.toHaveBeenCalled()
  })

  it('does not start a demo download if the browser-only cache read was cancelled', async () => {
    const controller = new AbortController()
    const d = deps({ loadCached: vi.fn(async () => { controller.abort(); return null }) })
    await expect(loadAuthoritativeCaseStudy({ caseKey: 'local', onBackend: false, demoKind: 'brain_mri', signal: controller.signal }, d)).rejects.toThrow()
    expect(d.fetchDemo).not.toHaveBeenCalled()
    expect(d.fetchBackend).not.toHaveBeenCalled()
  })

})
