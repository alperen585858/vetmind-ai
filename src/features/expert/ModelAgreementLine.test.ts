import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { ModelAgreementLine } from './ModelAgreementLine'

const api = vi.hoisted(() => ({ runs: vi.fn() }))
vi.mock('../../shared/api', () => ({ fetchCaseModelRuns: api.runs }))
vi.mock('../../shared/shell/LocaleContext', () => ({
  useLocale: () => ({ t: (key: string, v?: { n: number }) => (v ? `${key}=${v.n}` : key), locale: 'tr' }),
}))
beforeEach(() => void vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))

const run = (id: string, findings: object[]) => ({
  run_id: id, model_id: id, declared_source_kind: 'mock', source_kind: 'mock', outcome: findings.length ? 'findings' : 'no_findings', output: { findings },
})
const finding = { finding_id: '1', finding_code: 'X', description: 'x', anatomical_location: 'Beyin', finding_status: 'suspected' }
const entry = (runs: object[], is_latest = true) => ({ job_id: 'j', is_latest, runs, conflicts: [] })

let tree!: ReturnType<typeof create>
async function show() {
  await act(async () => void (tree = create(createElement(ModelAgreementLine, { caseId: 'c', onOpen: () => {} }))))
  return JSON.stringify(tree.toJSON())
}

it('says what the models of the latest analysis agree on, marked as demo', async () => {
  api.runs.mockResolvedValue([entry([run('a', [finding]), run('b', [finding])])])
  const text = await show()
  expect(text).toContain('modelAgreement.compared=2 · modelAgreement.agree=1')
  expect(text).toContain('modelRuns.source.mock')
})
it('two models without a finding are not shown as a normal study', async () => {
  api.runs.mockResolvedValue([entry([run('a', []), run('b', [])])])
  expect(await show()).toContain('modelAgreement.noFindings')
})
it('an older analysis is never passed off as the latest one', async () => {
  api.runs.mockResolvedValue([entry([run('a', [finding]), run('b', [finding])], false)])
  expect(await show()).toBe('null')
})
it('a failed load is said, not hidden, and can be tried again', async () => {
  api.runs.mockRejectedValueOnce(new Error('x'))
  expect(await show()).toContain('modelAgreement.failed')
  api.runs.mockResolvedValue([entry([run('a', [finding]), run('b', [finding])])])
  await act(async () => tree.root.findByType('button').props.onClick())
  expect(JSON.stringify(tree.toJSON())).toContain('modelAgreement.compared=2')
})
