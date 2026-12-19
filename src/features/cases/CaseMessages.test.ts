import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { VetCase } from '../../shared/types'

const api = vi.hoisted(() => ({ getBackendCase: vi.fn(), createCaseInfoRequest: vi.fn() }))
vi.mock('../../shared/api', () => ({
  ...api,
  appendCaseClinicalNote: vi.fn(),
  closeCaseInfoRequest: vi.fn(),
  replyCaseInfoRequest: vi.fn(),
}))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k, locale: 'tr' }) }))
vi.mock('../../shared/shell/AppContext', () => ({
  useApp: () => ({ role: 'vet', pushToast: vi.fn(), hydrateBackendCase: vi.fn().mockResolvedValue(undefined) }),
}))
import { CaseMessages } from './CaseMessages'

const row = { id: 'case-1', backendCaseId: 'case-1', fromBackend: true } as VetCase
const asked = { info_requests: [{ request_id: 'q1', body: 'Sol mu sag mi?', status: 'ANSWERED', to_role: 'expert', reply: 'Sag' }], clinical_notes_log: [] }
let tree: ReactTestRenderer
const text = () => JSON.stringify(tree.toJSON())
const click = (id: string) => act(async () => tree.root.findByProps({ 'data-testid': id }).props.onClick())

beforeEach(async () => {
  api.createCaseInfoRequest.mockReset().mockResolvedValue({})
  api.getBackendCase.mockReset()
})

it('says that the questions could not be loaded, and loads them on a retry', async () => {
  api.getBackendCase.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(asked)
  await act(async () => void (tree = create(createElement(CaseMessages, { c: row }))))
  expect(text()).toContain('summaryTab.messagesFailed')
  await click('case-messages-retry')
  expect(text()).not.toContain('summaryTab.messagesFailed')
  expect(text()).toContain('Sol mu sag mi?')
})

it('keeps what was shown when a later load fails', async () => {
  api.getBackendCase.mockResolvedValueOnce(asked).mockRejectedValueOnce(new Error('503'))
  await act(async () => void (tree = create(createElement(CaseMessages, { c: row }))))
  await act(async () => tree.root.findByProps({ 'data-testid': 'case-message-input' }).props.onChange({ target: { value: 'Yeni soru' } }))
  await click('info-request-send')
  expect(text()).toContain('summaryTab.messagesFailed')
  expect(text()).toContain('Sol mu sag mi?')
})

it('never shows the questions of the case before', async () => {
  api.getBackendCase.mockResolvedValueOnce(asked).mockRejectedValueOnce(new Error('503'))
  await act(async () => void (tree = create(createElement(CaseMessages, { c: row }))))
  await act(async () => tree.update(createElement(CaseMessages, { c: { ...row, id: 'case-2', backendCaseId: 'case-2' } as VetCase })))
  expect(text()).not.toContain('Sol mu sag mi?')
  expect(text()).toContain('summaryTab.messagesFailed')
})
