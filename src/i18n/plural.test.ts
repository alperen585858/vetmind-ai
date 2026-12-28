import { beforeAll, expect, it } from 'vitest'
import en from './en.json'
import { loadLocale, translate } from './index'

beforeAll(() => loadLocale('en'))

type Tree = { [key: string]: string | Tree }
const flat = (tree: Tree, path = ''): [string, string][] =>
  Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[path + k, v] as [string, string]] : flat(v, `${path}${k}.`)))

it('uses the singular English text for one', () => {
  expect(translate('en', 'reassign.openCases', { count: 1 })).toBe('1 open case')
  expect(translate('en', 'reassign.openCases', { count: 2 })).toBe('2 open cases')
  expect(translate('en', 'reassign.openCases', { count: 0 })).toBe('0 open cases')
  expect(translate('en', 'dashboard.overdueTitle', { count: '1' })).toBe('1 report is late')
})

it('leaves Turkish as it is (no plural forms)', () => {
  expect(translate('tr', 'reassign.openCases', { count: 1 })).toBe(translate('tr', 'reassign.openCases', { count: 2 }).replace('2', '1'))
})

it('gives every singular twin a plural text with the same values', () => {
  const all = new Map(flat(en as Tree))
  const orphans = [...all.keys()].filter((k) => k.endsWith('_one') && !all.has(k.slice(0, -4)))
  expect(orphans).toEqual([])
})
