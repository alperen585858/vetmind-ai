import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, test, vi } from 'vitest'
const m = vi.hoisted(() => ({ get: vi.fn(), t: (k: string) => k }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: m.t }) }))
vi.mock('../../shared/api', () => ({ getReportVersion: m.get }))
import { PriorReport } from './PriorReport'

const render = async (props: { caseId: string; version: number }) => {
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(React.createElement(PriorReport, props)) })
  return tree
}
beforeEach(() => { m.get.mockReset() })

test('asks for exactly the approved version and shows the whole text', async () => {
  const long = 'Sentetik degerlendirme. '.repeat(40)
  m.get.mockResolvedValue({ content: { impression: { text: long }, findings: { text: 'Bulgu' }, recommendations: { text: '' } } })
  const tree = await render({ caseId: 'case-old', version: 3 })
  expect(m.get).toHaveBeenCalledWith('case-old', 3, expect.anything())
  const text = JSON.stringify(tree.toJSON())
  expect(text).toContain(long.trim())
  expect(tree.root.findAllByType('section')).toHaveLength(2)
})

test('a failed load says so instead of an empty report', async () => {
  m.get.mockRejectedValue(new Error('x'))
  const tree = await render({ caseId: 'case-old', version: 1 })
  expect(JSON.stringify(tree.toJSON())).toContain('patients.priorReportFailed')
})
