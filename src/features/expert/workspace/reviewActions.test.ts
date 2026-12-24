import { expect, it, vi } from 'vitest'
import { BackendUnavailableError } from '../../../shared/api/client'
import { createReviewActions } from './reviewActions'

it('approving while the server is away keeps the text in the editor and says it failed', async () => {
  const setText = vi.fn()
  const pushToast = vi.fn()
  const { decide } = createReviewActions({
    caseRow: { id: 'case-1' },
    caseKey: 'case-1',
    text: { klinikOzet: '', bulgular: 'typed', degerlendirme: '', ayiriciTanilar: '', oneriler: '' },
    setText,
    pushToast,
    setModal: vi.fn(),
    t: (key: string) => key,
    hydrateBackendCase: async (_id: string, onError?: (err: unknown) => void) => {
      onError?.(new BackendUnavailableError())
      return null
    },
  } as unknown as Parameters<typeof createReviewActions>[0])
  expect(await decide('approve')).toBe(false)
  expect(setText).not.toHaveBeenCalled()
  expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error', body: expect.stringContaining('auth.backendUnreachable') }))
})
