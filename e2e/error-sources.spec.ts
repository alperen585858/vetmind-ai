import { expect, test } from '@playwright/test'
import { loginAs } from './helpers/auth'

test('admin sees whether the errors of the reports come from the reading or the writing', async ({ page }) => {
  const zero = { reading: 0, writing: 0, unclear: 0 }
  const counts = {
    significant: { false_finding: { reading: 3, writing: 1 }, wrong_location: { unclear: 1 } },
    minor: { missed_finding: { writing: 2 } },
  }
  const perCase = { false_finding: 4, missed_finding: 0, wrong_location: 1, wrong_severity: 0 }
  // No evaluation has run in a fresh test system, so a result is put into the answer.
  await page.route('**/llm/eval/reference/latest', (route) =>
    route.fulfill({
      json: {
        file: 'ref-test.json', kind: 'reference', set: 'Sentetik', set_version: 1, synthetic: true, n_cases: 2, stability: [],
        runs: [{
          label: 'okuyan-model', mode: 'given', writer_model: '', judge_model: 'hakem', prompt_version: '',
          summary: {
            n_cases: 2, n_ok: 2, green: 0.6, green_std: null, matched_per_case: 3, significant_per_case: perCase,
            minor_per_case: perCase, cases_with_significant_error: 1, latency_s: 1, judge_agreement: null,
            error_sources: {
              n_cases: 1, n_unknown: 1, significant: { ...zero, reading: 3, writing: 1, unclear: 1 },
              minor: { ...zero, writing: 2 }, categories: counts,
            },
          },
          cases: [{ case_id: 'vaka-a', sources: counts }, { case_id: 'vaka-b', sources: null }],
        }],
      },
    }),
  )
  await loginAs(page, 'admin@demo.local')
  await page.goto('/model-performansi')
  const table = page.locator('[data-error-sources]')
  await expect(table.getByRole('row', { name: /^Uydurma bulgu/ })).toContainText('3 · 01 · 00 · 0')
  await expect(table.getByRole('row', { name: /^Toplam/ })).toContainText('3 · 01 · 21 · 0')
  await expect(table.getByRole('row', { name: /^vaka-a/ })).toContainText('3 · 01 · 21 · 0')
  await expect(table.getByText('vaka-b')).toHaveCount(0) // unknown is not shown as free of errors
  await expect(table.getByText(/1 vakada okumanın bulguları kayıtlı değil/)).toBeVisible()
})
