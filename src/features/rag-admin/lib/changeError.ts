import type { TranslateFn } from '../../../i18n'
import { ApiError } from '../../../shared/api'

/** Why a source could not be changed. Started without the embedding server, the backend keeps
 * the stored index and refuses every change. */
export function changeError(err: unknown, t: TranslateFn): string | undefined {
  if (err instanceof ApiError && err.code === 'rag_index_read_only') return t('admin.kbReadOnly')
  return err instanceof Error ? err.message : undefined
}
