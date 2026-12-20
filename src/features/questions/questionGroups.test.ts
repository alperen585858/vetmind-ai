import { expect, it } from 'vitest'
import type { QuestionItem, QuestionState } from '../../shared/api/questions'
import { questionGroups } from './questionGroups'

const q = (request_id: string, state: QuestionState) => ({ request_id, state }) as QuestionItem

it('puts what waits for me first, the oldest on top, and keeps answers newest first', () => {
  const groups = questionGroups([q('new', 'for_me'), q('a2', 'answered'), q('sent', 'waiting'), q('a1', 'closed'), q('old', 'for_me')])
  expect(groups.map((g) => [g.key, g.items.map((i) => i.request_id)])).toEqual([
    ['forMe', ['old', 'new']],
    ['waiting', ['sent']],
    ['answered', ['a2', 'a1']],
  ])
})

it('leaves empty groups out', () => {
  expect(questionGroups([])).toEqual([])
  expect(questionGroups([q('x', 'waiting')]).map((g) => g.key)).toEqual(['waiting'])
})
