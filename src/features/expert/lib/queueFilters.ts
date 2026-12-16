/** Worklist tab, kept in the URL so a link opens the same view (?acil=1, ?sla=az, ?bana=1). */
export type QueueView = 'all' | 'urgent' | 'sla' | 'mine'

export function viewFromParams(params: URLSearchParams): QueueView {
  if (params.get('sla') === 'az') return 'sla'
  if (params.get('acil') === '1') return 'urgent'
  if (params.get('bana') === '1') return 'mine'
  return 'all'
}
