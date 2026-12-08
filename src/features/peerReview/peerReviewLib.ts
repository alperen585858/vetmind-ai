import type { BackendPeerReview } from '../../shared/types'

/** Share of second reads that agreed with the original report (null when there were none). */
export function peerAgreement(reviewed: number | undefined, minor: number | undefined, major: number | undefined): number | null {
  if (!reviewed) return null
  return Math.max(0, reviewed - (minor ?? 0) - (major ?? 0)) / reviewed
}

/** What the case page shows about the second read, for this viewer. */
export type PeerReviewView = 'score' | 'waiting' | 'result' | 'request' | 'none'

export function peerReviewView(opts: {
  peerReview?: BackendPeerReview | null
  role: string | null | undefined
  me: string | null | undefined
  approved: boolean
}): PeerReviewView {
  const { peerReview: pr, role, approved } = opts
  const me = (opts.me ?? '').toLowerCase()
  if (role !== 'expert' && role !== 'clinic_owner' && role !== 'admin') return 'none'
  if (pr && !pr.completed_at) {
    if (role === 'expert' && pr.reviewer_id.toLowerCase() === me) return 'score'
    return 'waiting'
  }
  if (pr?.completed_at) return 'result'
  return approved && (role === 'clinic_owner' || role === 'admin') ? 'request' : 'none'
}
