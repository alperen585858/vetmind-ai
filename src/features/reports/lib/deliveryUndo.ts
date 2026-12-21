/** How long a "shared with the owner" mark can be taken back (mirrors DELIVERY_UNDO_WINDOW). */
export const DELIVERY_UNDO_MS = 24 * 60 * 60 * 1000

/** True while a mark made at `deliveredAt` can still be taken back. */
export function canUndoDelivery(deliveredAt: string | undefined, now: number = Date.now()): boolean {
  if (!deliveredAt) return false
  const at = Date.parse(deliveredAt)
  return Number.isFinite(at) && now - at <= DELIVERY_UNDO_MS
}
