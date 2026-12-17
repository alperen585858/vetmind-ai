import type { ModelRegressionResult } from '../../../shared/types'

/** "steady" only when points were compared: an empty comparison is not good news. */
export function regressionState(r: Pick<ModelRegressionResult, 'regression' | 'total'>): 'worse' | 'steady' | 'nothing' {
  if (r.regression) return 'worse'
  return r.total.points > 0 ? 'steady' : 'nothing'
}
