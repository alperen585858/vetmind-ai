import { expect, test, type APIRequestContext } from '@playwright/test'
import { loginAsExpert } from './helpers/auth'
import { openExpertReviewForCase } from './helpers/workflow'

const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

async function conflictingCase(request: APIRequestContext) {
  const res = await request.post(`${API}/cases`, {
    data: { patient_name: `Models-${Date.now().toString(36)}`, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Sentetik', scenario: 'conflicting' },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  const id = (await res.json()).case_id as string
  const an = await request.post(`${API}/cases/${id}/analyze`)
  expect(an.ok(), await an.text()).toBeTruthy()
  return id
}

test('radiologist sees each model on its own, marked as demo, with the conflict first', async ({ page, request }) => {
  const id = await conflictingCase(request)
  await loginAsExpert(page)
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()

  const models = page.getByRole('list', { name: 'Modeller' })
  await page.getByRole('tab', { name: /^Rapor/ }).first().click()
  // The line over the case says it before any tab is opened, and leads to the comparison.
  const line = page.locator('[data-model-agreement="conflict"]')
  await expect(line).toContainText(/2 model karşılaştırıldı · 1 bulguda çelişiyorlar/)
  await expect(line).toContainText('DEMO (mock)')
  await line.click()
  await expect(models.locator('[data-run-outcome="findings"]')).toHaveCount(2)
  await expect(models.getByText('DEMO (mock)')).toHaveCount(2)
  await expect(models.getByText('Gerçek model')).toHaveCount(0)
  await expect(page.getByText(/Demo çıktı/)).toBeVisible()
  await expect(models.getByText(/^Süre:/)).toHaveCount(2)

  const row = page.locator('[data-row-kind]').first()
  await expect(row).toHaveAttribute('data-row-kind', 'conflict')
  await expect(row.getByText('mock-brain-mri-v1', { exact: true })).toBeVisible()
  await expect(row.getByText('mock-brain-mri-alt-v1', { exact: true })).toBeVisible()
  await expect(row.getByText(/farklı bulgu türleri/)).toBeVisible()
})

test('expert edits leave the model records as they were; a vet cannot read them', async ({ request }) => {
  const id = await conflictingCase(request)
  const read = async () => (await request.get(`${API}/cases/${id}/model-runs`)).json()
  const before = await read()
  const findings = await (await request.get(`${API}/cases/${id}/findings`)).json()
  const evidence = findings.findings.flatMap((f: { evidence_references: { evidence_id: string }[] }) => f.evidence_references)[0].evidence_id
  const reject = await request.post(`${API}/cases/${id}/evidence/${evidence}/review`, { data: { action: 'reject' } })
  expect(reject.ok(), await reject.text()).toBeTruthy()
  expect(await read()).toEqual(before)
  const asVet = await request.get(`${API}/cases/${id}/model-runs`, { headers: { 'X-VetMind-Demo-Role': 'vet' } })
  expect(asVet.status()).toBe(403)
})

test('radiologist decides on findings, adds a missed one, and the summary counts them', async ({ page, request }) => {
  const id = await conflictingCase(request)
  await loginAsExpert(page)
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()

  const group = page.getByRole('group', { name: 'mock-brain-mri-v1 bulgusu için kararınız' })
  await group.getByRole('button', { name: 'Yanlış', exact: true }).click()
  await expect(group.getByRole('button', { name: 'Yanlış', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await group.getByRole('button', { name: 'Not ekle' }).click()
  await page.getByRole('textbox', { name: 'Not', exact: true }).fill('E2E notu')
  await page.getByRole('button', { name: 'Kaydet', exact: true }).last().click()
  await expect(page.getByText('E2E notu').first()).toBeVisible()
  await group.getByRole('button', { name: 'Kısmen doğru' }).click()
  await expect(group.getByRole('button', { name: 'Kısmen doğru' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Geçmiş (3)')).toBeVisible()

  await page.getByRole('button', { name: 'Kaçırılan bulgu ekle' }).click()
  await page.getByRole('textbox', { name: 'Gördüğünüz bulgu' }).fill('Ventrikül genişlemesi')
  await page.getByRole('checkbox', { name: 'mock-brain-mri-alt-v1' }).uncheck()
  await page.getByRole('button', { name: 'Kaydet', exact: true }).last().click()
  await expect(page.getByText(/Bildirmeyen: mock-brain-mri-v1 ·/)).toBeVisible()

  // Still there after a reload.
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()
  await expect(page.getByText('Ventrikül genişlemesi')).toBeVisible()
  await expect(page.getByText('Geçmiş (3)')).toBeVisible()

  const summary = await (await request.get(`${API}/models/review-summary`, { headers: { 'X-VetMind-Demo-Role': 'admin' } })).json()
  const row = summary.models.find((m: { model_id: string }) => m.model_id === 'mock-brain-mri-v1')
  expect(row.source).toBe('mock')
  expect(row.verdicts.partially_correct).toBeGreaterThanOrEqual(1)
  expect(row.correct_share).toBeNull()
})

test('two models that word the same finding differently share a row; the next disc stays apart', async ({ page, request }, info) => {
  const id = await conflictingCase(request)
  // The demo models cannot say this, so their stored answer is rewritten on its way to the page.
  await page.route(`**/cases/${id}/model-runs`, async (route) => {
    const entries = await (await route.fetch()).json()
    const [a, b] = entries[0].runs
    const say = (run: typeof a, texts: [string, string, string][]) => {
      const first = run.output.findings[0]
      run.output.findings = texts.map(([code, place, text], i) => ({
        ...first, finding_id: `f-${i}`, finding_code: code, anatomical_location: place, description: text, finding_status: 'suspected', laterality: 'UNKNOWN',
      }))
    }
    say(a, [['IVDD', 'C5-C6', 'C5-C6 diskinde protrüzyon şüphesi.']])
    say(b, [['DISC_HERNIATION', 'C5-6 disk aralığı', 'Disk materyali vertebral kanala taşıyor.'], ['DISC_HERNIATION', 'C6-C7', 'C6-C7 diskinde hafif taşma.']])
    entries[0].conflicts = []
    entries[0].matches = [{ members: [a, b].map((r) => ({ model_id: r.model_id, finding_id: 'f-0' })) }]
    await route.fulfill({ json: entries })
  })
  await loginAsExpert(page)
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()
  const row = page.locator('[data-row-kind="similar"]')
  await expect(row).toHaveCount(1)
  await expect(row.getByText('Benzer bulgu, farklı yazılmış')).toBeVisible()
  await expect(row.getByText(/C5-C6 diskinde protrüzyon/)).toBeVisible()
  await expect(row.getByText(/vertebral kanala taşıyor/)).toBeVisible()
  await expect(page.locator('[data-row-kind="single"]')).toHaveCount(1)
  await row.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('similar.png') })
})

test('the worklist marks a case whose models disagree and can list only those', async ({ page, request }) => {
  const id = await conflictingCase(request)
  const name = (await (await request.get(`${API}/cases/${id}`)).json()).patient_name as string
  const calm = await request.post(`${API}/cases`, {
    data: { patient_name: `Uyumlu-${Date.now().toString(36)}`, species: 'canine', modality: 'MR', anatomical_region: 'BRAIN', clinical_history: 'Sentetik' },
  })
  const calmCase = await calm.json()
  expect((await request.post(`${API}/cases/${calmCase.case_id}/analyze`)).ok()).toBeTruthy()

  await loginAsExpert(page)
  await page.goto('/kuyruk')
  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row.getByText('Modeller 1 bulguda çelişiyor')).toBeVisible()
  const calmRow = page.getByRole('row', { name: new RegExp(calmCase.patient_name) })
  await expect(calmRow).toBeVisible()
  await expect(calmRow.getByText(/çelişiyor/)).toHaveCount(0)

  const filter = page.getByRole('button', { name: /^Model çelişkisi kararı bekliyor/ })
  await filter.click()
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/celiski=1/)
  await expect(calmRow).toHaveCount(0)
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'Filtreleri temizle' }).first().click()
  await expect(calmRow).toBeVisible()

  // A radiologist decides the conflict: the case no longer waits in the filter.
  const entry = (await (await request.get(`${API}/cases/${id}/model-runs`)).json())[0]
  const decided = await request.post(`${API}/cases/${id}/model-decisions`, {
    data: { job_id: entry.job_id, kind: 'conflict', conflict_key: entry.conflict_rows[0].key, conflict_choice: 'cannot_tell' },
  })
  expect(decided.ok(), await decided.text()).toBeTruthy()
  await page.reload()
  await expect(row.getByText(/çelişiyor/)).toHaveCount(0)
})

test('radiologist sees which slices a model was shown and where it read each finding', async ({ page, request }) => {
  const id = await conflictingCase(request)
  // Demo models read no images, so the record of an image-reading model is put into the answer.
  await page.route(`**/cases/${id}/model-runs`, async (route) => {
    const response = await route.fetch()
    const entries = await response.json()
    const frame = (image: number | null, n: number, outcome: string) => ({
      outcome, image, series_instance_uid: '1', series_label: 'T2 TSE sagital', sop_instance_uid: `1.${n}`, instance_number: n, frame_index: 0,
    })
    entries[0].runs[0].reading_trace = {
      batches: [
        {
          number: 1, outcome: 'read', error: null, chat_model: 'okuyan-model', asked: 1,
          frames: [frame(1, 12, 'sent'), frame(2, 13, 'sent'), frame(null, 14, 'held_text')],
          findings: [
            { finding_code: 'X', image: 2, slice_link: 'named', from_checklist: false, output_index: 0, description: null },
            { finding_code: 'Y', image: null, slice_link: 'unnamed', from_checklist: false, output_index: null, description: 'Yeri belirsiz bulgu' },
          ],
        },
        { number: 2, outcome: 'failed', error: 'timeout', chat_model: 'okuyan-model', asked: 2, frames: [frame(1, 20, 'sent')], findings: [] },
      ],
    }
    await route.fulfill({ response, json: entries })
  })
  await loginAsExpert(page)
  await openExpertReviewForCase(page, id)
  await page.getByRole('tab', { name: /^Modeller/ }).click()

  const trace = page.locator('[data-reading-trace]')
  await expect(trace).toHaveCount(1) // the other model keeps no such record
  await trace.getByText('Modele giden kesitler: 3 / 4').click()
  await expect(trace.getByText(/Gönderildi: T2 TSE sagital 12, 13/)).toBeVisible()
  await expect(trace.getByText(/Üzerinde yazı olabileceği için tutuldu: T2 TSE sagital 14/)).toBeVisible()
  await expect(trace.getByText('(T2 TSE sagital, kesit 13)')).toBeVisible()
  await expect(trace.getByText(/Yeri belirsiz bulgu \(model kesit belirtmedi\)/)).toBeVisible()
  await expect(trace.locator('[data-batch-outcome="failed"]')).toContainText('süre doldu')
})
