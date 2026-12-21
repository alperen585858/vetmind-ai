import { ApiError } from '../../../shared/api/client'
import { loadCaseStudy, type CaseStudyDeps, type CaseStudyInput, type CaseStudySource as OriginalSource } from './caseStudy'

export type CaseStudySource = OriginalSource & { warning?: string }
type AuthorityInput = CaseStudyInput & { signal?: AbortSignal }

/** Only transient failures may fall back to local bytes. Permanent server
 * rejections are authoritative, including for demo cases. */
export function isTransientStudyFailure(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 408 || err.status === 429 || err.status >= 500
  return !(err instanceof DOMException && err.name === 'AbortError')
}

const message = (err: unknown) => err instanceof Error ? err.message : String(err)

/** The server result is authoritative, including an empty listing. Cached bytes
 * are an explicitly labelled fallback for temporary failures. Delegate local
 * and demo resolution to the existing loader so the demo fixture policy has a
 * single owner and can change independently of access handling. */
export async function loadAuthoritativeCaseStudy(input: AuthorityInput, deps: CaseStudyDeps): Promise<CaseStudySource> {
  const check = () => input.signal?.throwIfAborted()
  const demo = async (warning?: string): Promise<CaseStudySource> => {
    // The existing resolver may read the cache first. Do not let that override
    // an authoritative server response, or perform a second backend request.
    check()
    const resolved = await loadCaseStudy({ ...input, onBackend: false }, {
      ...deps,
      loadCached: async () => null,
      fetchDemo: async (...args) => {
        check()
        const files = await deps.fetchDemo(...args)
        check()
        return files
      },
    })
    check()
    return warning && resolved.kind === 'demoCase' ? { ...resolved, warning } : resolved
  }
  check()
  if (!input.onBackend) {
    const local = await deps.loadCached(input.caseKey)
    check()
    return local?.length ? { kind: 'cached', files: local } : demo()
  }
  try {
    const files = await deps.fetchBackend(input.caseKey)
    check()
    if (files.length) {
      void deps.cache(input.caseKey, files).catch(() => undefined)
      return { kind: 'backend', files }
    }
  } catch (err) {
    check()
    if (!isTransientStudyFailure(err)) throw err
    const cached = await deps.loadCached(input.caseKey).catch(() => null)
    check()
    if (cached?.length) return { kind: 'cached', files: cached, warning: message(err) }
    if (!input.demoKind) throw err
    return demo(message(err))
  }
  return demo()
}
