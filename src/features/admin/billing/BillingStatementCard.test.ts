import { describe, expect, it } from 'vitest'
import { unpricedKey } from './BillingStatementCard'

describe('unpricedKey', () => {
  it('asks whoever can set prices to complete the list', () => {
    expect(unpricedKey(true)).toBe('billing.unpriced')
  })
  it('tells the clinic owner why the total leaves those reports out, without a task they cannot do', () => {
    expect(unpricedKey(false)).toBe('billing.unpricedOwner')
  })
})
