import { expect, it } from 'vitest'
import en from './en.json'
import tr from './tr.json'

type Tree = { [key: string]: string | Tree }

const flat = (tree: Tree, path = ''): [string, string][] =>
  Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[path + k, v] as [string, string]] : flat(v, `${path}${k}.`)))
const names = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join()

it('uses {name}: {{name}} would show the braces to people', () => {
  const wrong = [...flat(tr as Tree), ...flat(en as Tree)].filter(([, v]) => v.includes('{{')).map(([k]) => k)
  expect(wrong).toEqual([])
})

it('fills in the same values in both languages', () => {
  const english = new Map(flat(en as Tree))
  const different = flat(tr as Tree).filter(([k, v]) => names(v) !== names(english.get(k) ?? '')).map(([k]) => k)
  expect(different).toEqual([])
})
