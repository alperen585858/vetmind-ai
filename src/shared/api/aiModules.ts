import type { BackendAnatomicalRegion, BackendModality, BackendSpecies } from '../types'
import { request } from './client'

export interface AiModules {
  /** False: the server sets no limit. */
  limited: boolean
  modules: { module_id: string; species: BackendSpecies; region: BackendAnatomicalRegion; modality: BackendModality }[]
}

/** The studies the AI writes a draft for; every other one goes straight to the specialist. */
export async function getAiModules(signal?: AbortSignal): Promise<AiModules> {
  return request('/ai-modules', { signal })
}
