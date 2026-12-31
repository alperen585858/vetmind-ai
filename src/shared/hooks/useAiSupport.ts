import { useEffect, useState } from 'react'
import { getAiModules, type AiModules } from '../api/aiModules'
import { aiSupport, type AiSupport } from '../lib/aiSupport'

/** The server's answer for this study; null while it is unknown, then the screen keeps its general text. */
export function useAiSupport(study: { species: string; region: string; modality: string }): {
  support: AiSupport | null
  moduleIds: string[]
} {
  const [scope, setScope] = useState<AiModules | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    getAiModules(controller.signal).then(setScope, () => undefined)
    return () => controller.abort()
  }, [])
  return { support: aiSupport(scope, study), moduleIds: scope?.modules.map((m) => m.module_id) ?? [] }
}
