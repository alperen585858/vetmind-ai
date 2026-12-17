import { describe, expect, it } from 'vitest'
import { screenStatusCounts } from './useCaseListCounts'

describe('screenStatusCounts', () => {
  it('maps lifecycle statuses to screen statuses and adds up the ones that share one', () => {
    expect(
      screenStatusCounts({
        approved: 12_000,
        awaiting_review: 300,
        revision_requested: 45,
        created: 2,
        awaiting_classification_confirmation: 3,
        analyzing: 4,
        failed: 1,
      }),
    ).toEqual({ onaylandi: 12_000, uzman_incelemesinde: 300, revizyon: 45, taslak: 5, ai_analizi: 4, analiz_basarisiz: 1 })
  })
  it('gives nothing for no cases', () => {
    expect(screenStatusCounts({})).toEqual({})
  })
})
