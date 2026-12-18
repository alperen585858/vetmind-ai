import type { QuestionItem } from '../../shared/api/questions'

export type QuestionGroup = { key: 'forMe' | 'waiting' | 'answered'; items: QuestionItem[] }

/** What the user has to do first, then what they wait for, then the answers. Empty groups are left out. */
export function questionGroups(items: QuestionItem[]): QuestionGroup[] {
  const groups: QuestionGroup[] = [
    // The longest waiting question first: it is the one to answer now.
    { key: 'forMe', items: items.filter((q) => q.state === 'for_me').reverse() },
    { key: 'waiting', items: items.filter((q) => q.state === 'waiting') },
    { key: 'answered', items: items.filter((q) => q.state === 'answered' || q.state === 'closed') },
  ]
  return groups.filter((g) => g.items.length > 0)
}
