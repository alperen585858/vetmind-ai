import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendReportVersionSummary } from '../../shared/types'

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../../shared/api', async (original) => ({ ...(await original<object>()), getReportVersion: api.get }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (key: string) => key }) }))

import { ReportVersionCompare } from '../../shared/ui/ReportVersionCompare'
import { previousVersion, ReportRevisionSimple } from './ReportRevisionSimple'

type Reply = { resolve: () => void; reject: () => void }
/** Requests waiting for an answer, by "case v". */
let waiting: Map<string, Reply>
/** v2 says B; every other version says A (v3 takes the change back). */
const finding = (caseId: string, v: number) => `${caseId} ${v === 2 ? 'B' : 'A'} text of v${v === 2 ? 2 : 'odd'}`

beforeEach(() => {
  waiting = new Map()
  api.get.mockReset()
  api.get.mockImplementation(
    (caseId: string, v: number) =>
      new Promise((resolve, reject) => {
        waiting.set(`${caseId} ${v}`, {
          resolve: () => resolve({ content: { findings: { text: finding(caseId, v) } } }),
          reject: () => reject(new Error('offline')),
        })
      }),
  )
})

const list = (...versions: number[]) => versions.map((version) => ({ version }) as BackendReportVersionSummary)
const text = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON())
const answer = (...keys: string[]) => act(async () => keys.forEach((k) => waiting.get(k)!.resolve()))
const fail = (key: string) => act(async () => waiting.get(key)!.reject())

describe('ReportVersionCompare', () => {
  const props = { caseId: 'c1', versions: list(1, 2, 3) }
  const open = async () => {
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = create(createElement(ReportVersionCompare, props))
    })
    return tree
  }
  const press = (tree: ReactTestRenderer) => act(async () => tree.root.findByType('button').props.onClick())
  const pickLeft = (tree: ReactTestRenderer, v: number) =>
    act(async () => tree.root.findAllByType('select')[0]!.props.onChange({ target: { value: String(v) } }))

  it('never shows the earlier texts under another version number', async () => {
    const tree = await open()
    await press(tree)
    await answer('c1 1', 'c1 3')
    expect(text(tree)).toContain(finding('c1', 1))
    await pickLeft(tree, 2)
    expect(text(tree)).not.toContain(finding('c1', 1))
    await press(tree)
    await answer('c1 2', 'c1 3')
    expect(text(tree)).toContain(finding('c1', 2))
  })

  it('ignores a late answer and a late error of the earlier choice', async () => {
    const tree = await open()
    await press(tree)
    const first = new Map(waiting)
    await pickLeft(tree, 2)
    await act(async () => [...first.values()].forEach((r) => r.resolve()))
    expect(text(tree)).not.toContain('text of')

    await press(tree)
    const second = waiting.get('c1 2')!
    await pickLeft(tree, 1)
    await act(async () => second.reject())
    expect(text(tree)).not.toContain('versionCompare.failed')
  })

  it('drops the choice and the texts with the case', async () => {
    const tree = await open()
    await pickLeft(tree, 2)
    await press(tree)
    await answer('c1 2', 'c1 3')
    await act(async () => tree.update(createElement(ReportVersionCompare, { caseId: 'c2', versions: list(1, 2) })))
    expect(text(tree)).not.toContain('text of')
    expect(tree.root.findAllByType('select').map((s) => s.props.value)).toEqual([1, 2])
  })

  it('compares again after an error', async () => {
    const tree = await open()
    await press(tree)
    await fail('c1 1')
    expect(text(tree)).toContain('versionCompare.failed')
    await press(tree)
    expect(text(tree)).not.toContain('versionCompare.failed')
    await answer('c1 1', 'c1 3')
    expect(text(tree)).toContain(finding('c1', 1))
  })
})

describe('ReportRevisionSimple', () => {
  const element = (shownVersion: number, versions = list(2, 1, 3)) =>
    createElement(ReportRevisionSimple, { caseId: 'c1', versions, shownVersion })
  const open = async (shown: number, versions?: BackendReportVersionSummary[]) => {
    let tree!: ReactTestRenderer
    await act(async () => {
      tree = create(element(shown, versions))
    })
    return tree
  }

  it('takes the nearest earlier version the reader has', () => {
    expect(previousVersion(list(5, 1, 3), 5)).toBe(3)
    expect(previousVersion(list(1, 3, 5), 3)).toBe(1)
    expect(previousVersion(list(1, 3, 5), 1)).toBeNull()
    expect(previousVersion([], 1)).toBeNull()
  })

  it('shows each change of a report that went A, B and back to A', async () => {
    const tree = await open(2)
    await answer('c1 1', 'c1 2')
    expect(text(tree)).toContain(finding('c1', 2))
    expect(text(tree)).not.toContain('versionCompare.unchanged')
    await act(async () => tree.update(element(3)))
    await answer('c1 2', 'c1 3')
    expect(text(tree)).toContain(finding('c1', 2))
    expect(text(tree)).not.toContain('versionCompare.unchanged')
    await act(async () => tree.update(element(1)))
    expect(tree.toJSON()).toBeNull()
  })

  it('keeps to the last version on a quick switch', async () => {
    const tree = await open(2)
    const late = [waiting.get('c1 1')!, waiting.get('c1 2')!]
    await act(async () => tree.update(element(5, list(1, 2, 3, 5))))
    await act(async () => late.forEach((r) => r.resolve()))
    expect(text(tree)).toContain('versionCompare.loadingShort')
    await answer('c1 3', 'c1 5')
    expect(text(tree)).toContain('versionCompare.unchanged')
  })

  it('offers a retry when the texts could not load', async () => {
    const tree = await open(2)
    await fail('c1 1')
    expect(text(tree)).toContain('versionCompare.loadFailed')
    await act(async () => tree.root.findByType('button').props.onClick())
    await answer('c1 1', 'c1 2')
    expect(text(tree)).toContain(finding('c1', 2))
  })
})
