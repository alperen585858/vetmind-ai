import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../shared/api'
import { changeError } from './changeError'

const t = (key: string) => key

describe('changeError', () => {
  it('explains that the index is kept while the embedding server is off', () => {
    expect(changeError(new ApiError({ status: 503, message: 'raw', code: 'rag_index_read_only' }), t)).toBe('admin.kbReadOnly')
  })
  it('shows the message of any other error', () => {
    expect(changeError(new ApiError({ status: 409, message: 'raw' }), t)).toBe('raw')
    expect(changeError('x', t)).toBeUndefined()
  })
})
