import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), status: vi.fn(), dismiss: vi.fn() }))
vi.mock('../../shared/api', () => ({ listPacsInbox: api.list, getPacsStatus: api.status, dismissPacsStudy: api.dismiss }))
vi.mock('../../shared/shell/LocaleContext', () => ({ useLocale: () => ({ t: (k: string) => k, intlLocale: 'tr-TR' }) }))
vi.mock('../../shared/shell/AppContext', () => ({ useApp: () => ({ pushToast: vi.fn() }) }))
vi.mock('../../shared/hooks/useLocalizedNavigate', () => ({ useLocalizedNavigate: () => vi.fn() }))
// Yes to our own question dialog (its buttons: src/shared/ui/useConfirm.test.ts).
vi.mock('../../shared/ui/useConfirm', () => ({ useConfirm: () => [async () => true, null] }))
vi.mock('../../shared/ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('../../shared/ui/SpeciesIcon3D', () => ({ SpeciesIcon3D: () => null }))

let tree: ReturnType<typeof create>
afterEach(async () => {
  if (tree) await act(async () => tree.unmount())
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function render(poll = { refresh: () => {} }) {
  vi.stubGlobal('window', { setInterval: (refresh: () => void) => { poll.refresh = refresh; return 1 }, clearInterval: () => undefined })
  vi.resetModules()
  const { default: PacsInbox } = await import('./PacsInbox')
  await act(async () => { tree = create(createElement(PacsInbox)) })
  return tree
}

const text = (tree: ReturnType<typeof create>) => JSON.stringify(tree.toJSON())

it('says when the clinic is connected but nothing has arrived', async () => {
  api.list.mockResolvedValue([])
  api.status.mockResolvedValue({ configured: true, last_used_at: null })
  const tree = await render()
  expect(text(tree)).toContain('pacs.statusOn')
  expect(text(tree)).toContain('pacs.noSendYet')
  expect(text(tree)).toContain('pacs.emptyTitle')
})

it('turns amber when the device has been silent, and stays green otherwise', async () => {
  api.list.mockResolvedValue([])
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  api.status.mockResolvedValue({ configured: true, last_used_at: daysAgo(8) })
  const silent = text(await render())
  expect(silent).toContain('pacs.statusSilent')
  expect(silent).toContain('pacs.silentHint')
  expect(silent).not.toContain('pacs.statusOn')
  await act(async () => tree.unmount())
  api.status.mockResolvedValue({ configured: true, last_used_at: daysAgo(1) })
  const fresh = text(await render())
  expect(fresh).toContain('pacs.statusOn')
  expect(fresh).not.toContain('pacs.silentHint')
})

it('lists waiting studies and tells vets when there is no connection', async () => {
  api.list.mockResolvedValue([
    { ingest_id: 'i1', patient_name: 'Pax', species: 'canine', breed: 'Beagle', modality: 'MR', series_count: 1, instance_count: 3, received_parts: 1, created_at: '2026-12-07T09:00:00Z', blocked: false },
  ])
  api.status.mockResolvedValue({ configured: false })
  const tree = await render()
  expect(text(tree)).toContain('Pax')
  expect(text(tree)).toContain('pacs.notConnectedHint')
  expect(text(tree)).not.toContain('pacs.emptyTitle')
})

it('warns when part of the study is already in a case', async () => {
  api.list.mockResolvedValue([
    { ingest_id: 'i2', patient_name: 'Boncuk', species: 'feline', series_count: 1, instance_count: 2, received_parts: 1, created_at: '2026-12-07T09:00:00Z', blocked: false, related_case_id: 'VM-2026-0042' },
  ])
  api.status.mockResolvedValue({ configured: true, last_used_at: '2026-12-07T09:00:00Z' })
  const tree = await render()
  expect(text(tree)).toContain('pacs.relatedCase')
})

it('distinguishes an initial request failure from a successful empty retry', async () => {
  api.list.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce([])
  api.status.mockResolvedValue({ configured: true })
  const tree = await render()
  expect(text(tree)).toContain('pacs.inboxUnavailable')
  expect(text(tree)).not.toContain('pacs.emptyTitle')
  const retry = tree.root.findByProps({ children: 'common.retry' })
  await act(async () => retry.props.onClick())
  expect(api.list).toHaveBeenCalledTimes(2)
  expect(text(tree)).toContain('pacs.emptyTitle')
  expect(text(tree)).not.toContain('pacs.inboxUnavailable')
})

it('retains the last successful list through a failed poll and replaces it on recovery', async () => {
  api.list.mockResolvedValueOnce([{
    ingest_id: 'retained', patient_name: 'Boncuk', species: 'feline', created_at: '2026-12-07T09:00:00Z',
  }]).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
  api.status.mockResolvedValue({ configured: true })
  const poll = { refresh: () => {} }
  const tree = await render(poll)
  await act(async () => poll.refresh())
  expect(text(tree)).toContain('Boncuk')
  expect(text(tree)).toContain('pacs.inboxStale')
  expect(text(tree)).not.toContain('pacs.emptyTitle')
  await act(async () => poll.refresh())
  expect(text(tree)).toContain('pacs.emptyTitle')
  expect(text(tree)).not.toContain('pacs.inboxStale')
  expect(text(tree)).not.toContain('Boncuk')
})

it('marks a previously empty snapshot as stale if the next poll fails', async () => {
  api.list.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'))
  api.status.mockResolvedValue({ configured: true })
  const poll = { refresh: () => {} }
  const tree = await render(poll)
  expect(text(tree)).toContain('pacs.emptyTitle')
  await act(async () => poll.refresh())
  expect(text(tree)).toContain('pacs.inboxStale')
  expect(text(tree)).not.toContain('pacs.emptyTitle')
})

it('a refresh that started before a dismissal does not bring the study back (#302)', async () => {
  const pax = { ingest_id: 'gone', patient_name: 'Pax', species: 'canine', created_at: '2026-12-07T09:00:00Z' }
  let late!: (rows: unknown[]) => void
  api.list
    .mockResolvedValueOnce([pax])
    .mockImplementationOnce(() => new Promise((done) => { late = done }))
    .mockResolvedValueOnce([])
  api.status.mockResolvedValue({ configured: true })
  api.dismiss.mockResolvedValue(undefined)
  const poll = { refresh: () => {} }
  const tree = await render(poll)
  expect(text(tree)).toContain('Pax')

  await act(async () => { void poll.refresh() }) // still waiting for the server
  const dismiss = tree.root.findByProps({ 'aria-label': 'pacs.dismiss' })
  await act(async () => dismiss.props.onClick())
  expect(text(tree)).not.toContain('Pax')

  await act(async () => late([pax])) // the stale answer arrives after the dismissal
  expect(text(tree)).not.toContain('Pax')
  await act(async () => poll.refresh())
  expect(text(tree)).toContain('pacs.emptyTitle')
})
