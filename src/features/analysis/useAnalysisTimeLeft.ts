import { useEffect, useState } from 'react'
import { getAnalysisTimeLeft, type AnalysisTimeLeft, type BackendAnalysisJob } from '../../shared/api/analysis'

type Received = { jobId: string; estimate: AnalysisTimeLeft; receivedAtMs: number }

/** Asks again only when the job moved on; between two answers the screen counts down. Null: nothing to show. */
export function useAnalysisTimeLeft(job: BackendAnalysisJob | null): Received | null {
  const [received, setReceived] = useState<Received | null>(null)
  const jobId = job?.status === 'running' ? job.job_id : null
  const step = [job?.pipeline_stage, job?.vision_batch_index, job?.vision_batch_total, job?.vision_frames_analyzed].join('|')

  useEffect(() => {
    if (!jobId) return
    const abort = new AbortController()
    getAnalysisTimeLeft(jobId, abort.signal)
      .then((estimate) => {
        if (!abort.signal.aborted) setReceived({ jobId, estimate, receivedAtMs: Date.now() })
      })
      .catch(() => {
        // An old range would be wrong for the new step; the analysis itself is not affected.
        if (!abort.signal.aborted) setReceived(null)
      })
    return () => abort.abort()
  }, [jobId, step])

  return received && received.jobId === jobId ? received : null
}
