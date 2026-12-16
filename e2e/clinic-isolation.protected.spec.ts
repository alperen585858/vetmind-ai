import { expect, request as apiRequest, test, type APIRequestContext } from '@playwright/test'
import { syntheticDicom } from '../src/shared/lib/__fixtures__/syntheticDicom'
import { loginProtected } from './helpers/protectedAuth'

/**
 * Issue #349: with sign-in on, a vet of clinic B never sees a case of clinic A —
 * not in the case list, not in its search, not by opening the case URL, not over the API.
 * Runs under playwright project `e2e-protected`. Synthetic DICOM only.
 */
const API = process.env.E2E_API_URL || 'http://127.0.0.1:8000/api/v1'

async function signedIn(email: string): Promise<APIRequestContext> {
  const anon = await apiRequest.newContext()
  const res = await anon.post(`${API}/auth/login`, { data: { email, password: 'demo1234' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const token = (await res.json()).access_token as string
  await anon.dispose()
  return apiRequest.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
}

async function openCase(api: APIRequestContext, patient: string): Promise<string> {
  // The demo study endpoint is off in protected mode: upload a tiny synthetic DICOM instead.
  const series = `1.2.826.0.349.${Date.now()}.${Math.floor(Math.random() * 1e6)}`
  const dcm = syntheticDicom({
    rows: 2,
    cols: 2,
    samples: [0, 1, 2, 3],
    studyInstanceUid: `${series}.0`,
    seriesInstanceUid: `${series}.2`,
    sopInstanceUid: `${series}.2.1`,
  })
  const up = await api.post(`${API}/dicom/upload`, {
    multipart: {
      files: { name: 'IM0001.dcm', mimeType: 'application/dicom', buffer: Buffer.from(dcm) },
      patient_name: patient,
      species: 'canine',
      clinical_history: 'Synthetic isolation E2E.',
    },
  })
  expect(up.ok(), await up.text()).toBeTruthy()
  const ingestId = (await up.json()).ingest_id as string
  const conf = await api.post(`${API}/dicom/ingestions/${ingestId}/confirm`, {
    data: {
      accept_suggestion: false,
      modality: 'MR',
      anatomical_region: 'BRAIN',
      imaging_source_permission_verified: true,
      imaging_analysis_consent_verified: true,
    },
  })
  expect(conf.ok(), await conf.text()).toBeTruthy()
  return (await conf.json()).case_id as string
}

test.describe('Clinic isolation (issue #349)', () => {
  test('a vet of clinic A cannot reach a case of clinic B by any path', async ({ page }) => {
    const tag = Date.now().toString(36)
    const own = `IsoE2EOwnA${tag}`
    const foreign = `IsoE2EForeignB${tag}`

    const vetA = await signedIn('vet@demo.local')
    const vetB = await signedIn('vet-b@demo.local')
    const ownCase = await openCase(vetA, own)
    const foreignCase = await openCase(vetB, foreign)

    // API: the foreign case is refused, and no list or search returns it.
    expect((await vetA.get(`${API}/cases/${foreignCase}`)).status()).toBeGreaterThanOrEqual(400)
    const list = await vetA.get(`${API}/cases?q=${encodeURIComponent(foreign)}`)
    expect(await list.text()).not.toContain(foreignCase)
    expect((await vetB.get(`${API}/cases/${foreignCase}`)).ok()).toBeTruthy()

    await loginProtected(page, 'vet@demo.local')

    // Case list: own case is shown, the foreign one is not.
    await page.goto('/vakalar')
    await expect(page.getByText(own).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(foreign)).toHaveCount(0)

    // List search for the tag both names share: the filter shows the own case only.
    await page.getByRole('searchbox').first().fill(tag)
    await expect(page.getByText(own).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(foreign)).toHaveCount(0)

    // Direct URL: not found, and no patient name on the page.
    await page.goto(`/vakalar/${foreignCase}`)
    await expect(page.getByText('Vaka bulunamadı').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(foreign)).toHaveCount(0)

    // Own case still opens.
    await page.goto(`/vakalar/${ownCase}`)
    await expect(page.getByText(own).first()).toBeVisible({ timeout: 20_000 })

    await vetA.dispose()
    await vetB.dispose()
  })
})
