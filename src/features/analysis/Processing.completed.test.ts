import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import Processing from './Processing'

const state = vi.hoisted(() => ({
  getCase: vi.fn(),
  getJob: vi.fn(),
  app: null as unknown,
  t: (key: string) => key,
}))
state.app = {
  getCase: () => ({ id: 'case-1', backendCaseId: 'case-1', no: 'VM-1', status: 'ai_analizi', patient: { name: 'Fındık', species: 'dog' } }),
  updateCase: vi.fn(),
  hydrateBackendCase: async () => undefined,
  pushToast: vi.fn(),
  role: 'vet',
}
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: 'case-1' }) }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => state.app }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: state.t, locale: 'tr' }) }))
vi.mock('../../shared/ui/AiQuotaNotice', () => ({ AiQuotaNotice: () => null }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('./useAnalysisTimeLeft', () => ({ useAnalysisTimeLeft: () => null }))
vi.mock('./analysisTasks', () => ({ useAnalysisTasks: () => [], uploadFraction: () => null }))
vi.mock('../../shared/api', () => ({ getBackendCase: state.getCase, getAnalysisJob: state.getJob }))

async function open() {
  let tree!: ReturnType<typeof create>
  await act(async () => { tree = create(createElement(Processing)) })
  return { tree, saysCompleted: () => JSON.stringify(tree.toJSON()).includes('cases.processing.completedHint') }
}

beforeEach(() => { state.getCase.mockReset(); state.getJob.mockReset() })

it('does not say the analysis is complete before the job status is known', async () => {
  state.getCase.mockReturnValue(new Promise(() => undefined))
  const { tree, saysCompleted } = await open()
  expect(saysCompleted()).toBe(false)
  await act(async () => tree.unmount())
})

it('does not say the analysis is complete for a case without a job', async () => {
  state.getCase.mockResolvedValue({ latest_job_id: null })
  const { tree, saysCompleted } = await open()
  expect(saysCompleted()).toBe(false)
  await act(async () => tree.unmount())
})

it('says so once the job is completed', async () => {
  state.getCase.mockResolvedValue({ latest_job_id: 'job-1' })
  state.getJob.mockResolvedValue({ job_id: 'job-1', status: 'completed', outcome: 'completed' })
  const { tree, saysCompleted } = await open()
  expect(saysCompleted()).toBe(true)
  await act(async () => tree.unmount())
})

it('says why a case was not read instead of calling its image type unsupported', async () => {
  state.getCase.mockResolvedValue({ latest_job_id: 'job-1' })
  state.getJob.mockResolvedValue({ job_id: 'job-1', status: 'completed', outcome: 'unsupported', not_analyzed_reasons: ['DENIED_CONSENT_UNVERIFIED'] })
  const { tree } = await open()
  const shown = JSON.stringify(tree.toJSON())
  expect(shown).toContain('cases.detail.notRead')
  expect(shown).not.toContain('cases.processing.unsupportedMsg')
  await act(async () => tree.unmount())
})
