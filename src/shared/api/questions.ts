import type { BackendAnatomicalRegion, BackendModality, BackendSpecies } from '../types'
import { request } from './client'

/** Questions between vet and radiologist over all cases; asking and answering: ./workflow. */

export type QuestionState = 'for_me' | 'waiting' | 'answered' | 'closed'

export interface QuestionItem {
  request_id: string
  case_id: string
  patient_name: string
  species: BackendSpecies
  modality: BackendModality
  anatomical_region: BackendAnatomicalRegion
  state: QuestionState
  /** The signed-in user asked it. */
  mine: boolean
  from_role: string
  from_name?: string | null
  to_role: string
  body: string
  reply?: string | null
  created_at: string
  answered_at?: string | null
  /** Unread notification about this answer; null once it was seen. */
  new_answer_notice?: string | null
}

export async function listQuestions(signal?: AbortSignal): Promise<QuestionItem[]> {
  return (await request<{ items: QuestionItem[] }>('/questions', { signal })).items
}

export async function countQuestions(signal?: AbortSignal): Promise<{ for_me: number; new_answers: number }> {
  return request('/questions/count', { signal })
}
