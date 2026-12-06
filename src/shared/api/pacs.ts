import type { PacsConnection, PacsInboxItem } from '../types'
import { request } from './client'

/** Studies the clinic's PACS sent that no one has opened yet. */
export function listPacsInbox(): Promise<PacsInboxItem[]> {
  return request<PacsInboxItem[]>('/pacs/inbox')
}

export function dismissPacsStudy(ingestId: string): Promise<void> {
  return request<void>(`/pacs/inbox/${encodeURIComponent(ingestId)}/dismiss`, { method: 'POST' })
}

export function getPacsConnection(): Promise<PacsConnection> {
  return request<PacsConnection>('/pacs/connection')
}

/** Creates (or replaces) the clinic's connection key. The key is only shown in this answer. */
export function createPacsKey(): Promise<PacsConnection> {
  return request<PacsConnection>('/pacs/connection/token', { method: 'POST' })
}

export function revokePacsKey(): Promise<PacsConnection> {
  return request<PacsConnection>('/pacs/connection/token', { method: 'DELETE' })
}
