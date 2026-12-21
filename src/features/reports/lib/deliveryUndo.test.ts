import { describe, expect, it } from 'vitest'
import { canUndoDelivery, DELIVERY_UNDO_MS } from './deliveryUndo'

describe('canUndoDelivery', () => {
  const at = '2026-12-21T10:00:00Z'
  const t0 = Date.parse(at)
  it('is false when the report was never marked shared', () => {
    expect(canUndoDelivery(undefined, t0)).toBe(false)
  })
  it('is true within a day of the mark', () => {
    expect(canUndoDelivery(at, t0 + 60_000)).toBe(true)
    expect(canUndoDelivery(at, t0 + DELIVERY_UNDO_MS)).toBe(true)
  })
  it('is false after a day or for a broken date', () => {
    expect(canUndoDelivery(at, t0 + DELIVERY_UNDO_MS + 1)).toBe(false)
    expect(canUndoDelivery('not-a-date', t0)).toBe(false)
  })
})
