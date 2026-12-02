import { apiClient } from '../../services/api-client'
import type { BuildMemory } from './conversation-memory'

export interface ConversationSummary { id: number; title: string; revision: number; updated_at: string }
export interface SavedConversation<T> extends ConversationSummary {
  working_state?: BuildMemory
  messages: Array<{ turn_id: string; created_at: string; payload: T }>
}

const root = '/api/v1/ai-conversations'
const options = { timeout: 10_000 }
export async function listConversations(page: number) {
  return (await apiClient.get<{ data: ConversationSummary[]; current_page: number; last_page: number }>(root, { ...options, params: { page } })).data
}
export async function createConversation() {
  return (await apiClient.post<{ data: ConversationSummary }>(root, { title: 'New conversation' }, options)).data.data
}
export async function loadConversation<T>(id: number) {
  return (await apiClient.get<{ data: SavedConversation<T> }>(root + '/' + id, options)).data.data
}
export async function renameConversation(id: number, title: string) {
  return (await apiClient.patch<{ data: ConversationSummary }>(root + '/' + id, { title }, options)).data.data
}
export async function deleteConversation(id: number) {
  await apiClient.delete(root + '/' + id, options)
}
export async function saveTurn<T>(chat: ConversationSummary, turnId: string, payload: T, workingState?: BuildMemory) {
  return (await apiClient.post<{ revision: number }>(root + '/' + chat.id + '/messages', {
    revision: chat.revision, turn_id: turnId, payload, working_state: workingState,
  }, options)).data.revision
}
