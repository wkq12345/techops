import { useEffect, useRef, useState } from 'react'
import { createConversation, deleteConversation, listConversations, loadConversation, renameConversation, saveTurn, type ConversationSummary } from './conversation-api'
import type { BuildMemory } from './conversation-memory'

export interface ConversationTurn { id: string; state: string }

export function useConversation<T extends ConversationTurn>(restore: (turns: T[]) => void) {
  const [chat, setChat] = useState<ConversationSummary>()
  const [working, setWorking] = useState<BuildMemory>({})
  const [history, setHistory] = useState<{ data: ConversationSummary[]; current_page: number; last_page: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unsaved, setUnsaved] = useState(false)
  const selected = useRef<ConversationSummary | undefined>(undefined)
  const writes = useRef(new Map<string, { turn: T; state?: BuildMemory }>())
  const active = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; writes.current.clear() }
  }, [])


  async function flush() {
    if (!mounted.current || active.current || !writes.current.size) return
    active.current = true
    setBusy(true)
    setError('')
    try {
      if (!selected.current) {
        const created = await createConversation()
        if (!mounted.current) return
        if (!created?.id) throw new Error('No conversation ID')
        selected.current = created
        setChat(created)
      }
      for (const [id, entry] of writes.current) {
        const { id: _id, ...payload } = entry.turn
        const revision: number = await saveTurn(selected.current, id, payload, entry.state)
        if (!mounted.current) return
        selected.current = { ...selected.current, revision }
        if (writes.current.get(id) === entry) writes.current.delete(id)
      }
      setChat(selected.current)
    } catch {
      if (mounted.current) setError('Chat could not save. Retry, or reload the conversation if it changed in another tab.')
    } finally {
      active.current = false
      if (mounted.current) { setUnsaved(writes.current.size > 0); setBusy(false) }
    }
  }

  function persist(turn: T, state?: BuildMemory) {
    if (state) setWorking(previous => ({ ...previous, ...state }))
    writes.current.set(turn.id, { turn, state: { ...writes.current.get(turn.id)?.state, ...state } })
    if (!Object.keys(writes.current.get(turn.id)?.state ?? {}).length) writes.current.set(turn.id, { turn })
    setUnsaved(true)
    void flush()
  }

  async function perform(task: () => Promise<void>, message: string) {
    if (active.current) return false
    active.current = true
    setBusy(true)
    setError('')
    try { await task(); return true }
    catch { setError(message); return false }
    finally { active.current = false; setBusy(false); void flush() }
  }

  function start(discard = false) {
    if (active.current || (writes.current.size && !discard)) return false
    writes.current.clear()
    setUnsaved(false)
    selected.current = undefined
    setChat(undefined)
    setWorking({})
    setError('')
    restore([])
    return true
  }

  return {
    chat, working, busy, error, unsaved, history, persist, flush, start,
    list(page: number) {
      return perform(async () => setHistory(await listConversations(page)), 'Could not load conversations. Try again.')
    },
    resume(id: number, discard = false) {
      if (writes.current.size && !discard) return Promise.resolve(false)
      return perform(async () => {
        const saved = await loadConversation<Omit<T, 'id'>>(id)
        writes.current.clear()
        setUnsaved(false)
        selected.current = saved
        setChat(saved)
        setWorking(saved.working_state ?? {})
        restore(saved.messages.map(message => ({ ...message.payload, id: message.turn_id } as T)))
      }, 'Could not open the conversation. Try again.')
    },
    rename(title: string) {
      const current = selected.current
      if (!current) return Promise.resolve(false)
      return perform(async () => {
        const renamed = await renameConversation(current.id, title)
        selected.current = renamed
        setChat(renamed)
        setHistory(previous => previous && { ...previous, data: previous.data.map(row => row.id === renamed.id ? renamed : row) })
      }, 'Could not rename the conversation. Try again.')
    },
    remove() {
      const current = selected.current
      if (!current || writes.current.size) return Promise.resolve(false)
      return perform(async () => {
        await deleteConversation(current.id)
        selected.current = undefined
        setChat(undefined)
        setWorking({})
        restore([])
        setHistory(previous => previous && { ...previous, data: previous.data.filter(row => row.id !== current.id) })
      }, 'Could not delete the conversation. Try again.')
    },
  }
}
