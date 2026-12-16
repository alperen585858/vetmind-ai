import { expect, it } from 'vitest'
import { titleWithCount } from './NotificationBell'

it('puts the count in front of the title, once', () => {
  const one = titleWithCount('VetMind AI', 1)
  expect(one).toBe('(1) VetMind AI')
  expect(titleWithCount(one, 12)).toBe('(12) VetMind AI')
  expect(titleWithCount(titleWithCount(one, 250), 3)).toBe('(3) VetMind AI')
  expect(titleWithCount('(99+) VetMind AI', 0)).toBe('VetMind AI')
})
