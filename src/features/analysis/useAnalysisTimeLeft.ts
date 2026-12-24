import { useEffect, useState } from 'react'
import { getAnalysisTimeLeft, type AnalysisTimeLeft, type BackendAnalysisJob } from '../../shared/api/analysis'

type Received = { jobId: string; estimate: AnalysisTimeLeft; receivedAtMs: number }

const QUEUE_POLL_MS = 5000

/** Asks again only when the job moved on (while it waits in line: every few seconds); between two answers the screen counts down. Null: nothing to show. */
export function useAnalysisTimeLeft(job: BackendAnalysisJob | null): Received | null {
  const [received, setReceived] = useState<Received | null>(null)
  const queued = job?.status === 'queued'
  const jobId = job && (queued || job.status === 'running') ? job.job_id : null
  const step = [job?.pipeline_stage, job?.vision_batch_index, job?.vision_batch_total, job?.vision_frames_analyzed].join('|')

  useEffect(() => {
    if (!jobId) return
    const abort = new AbortController()
    const ask = () =>
      getAnalysisTimeLeft(jobId, abort.signal)
        .then((estimate) => {
          if (!abort.signal.aborted) setReceived({ jobId, estimate, receivedAtMs: Date.now() })
        })
        .catch(() => {
          // An old range would be wrong for the new step; the analysis itself is not affected.
          if (!abort.signal.aborted) setReceived(null)
        })
    void ask()
    const timer = queued ? window.setInterval(() => void ask(), QUEUE_POLL_MS) : undefined
    return () => {
      window.clearInterval(timer)
      abort.abort()
    }
  }, [jobId, queued, step])

  return received && received.jobId === jobId ? received : null
}
