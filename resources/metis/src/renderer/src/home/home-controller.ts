/**
 * The Home window's state, outside React so every rule is testable without a DOM (G51). It reads one snapshot from main
 * at a time and never keeps its own copy of selection, read state, pins or archive: after any change it reads main
 * again. Every reply is validated against the shared contract; anything malformed reads as unavailable.
 */
import { MutationResultSchema, SearchResultSchema, type SearchHit } from '../../../shared/conversation-workspace'
import { HistoryResultSchema, HISTORY_PAGE_MAX, type TurnView } from '../../../shared/conversations'
import { HomeSnapshotSchema, type HomeSnapshotOk } from '../../../shared/home'

export interface HomeApi {
  snapshot(): Promise<unknown>
  select(conversationId: string | null): Promise<unknown>
  markRead(conversationId: string, throughTurnId: string): Promise<unknown>
  markUnread(conversationId: string): Promise<unknown>
  setArchived(conversationId: string, archived: boolean): Promise<unknown>
  setPinned(kind: 'conversation' | 'assistant', id: string, pinned: boolean): Promise<unknown>
  search(query: string, options: { limit: number; includeArchived?: boolean }): Promise<unknown>
  history(conversationId: string, options: { limit: number; before?: string; after?: string }): Promise<unknown>
  onChanged(listener: () => void): () => void
}

export type HomeStatus = 'loading' | 'ready' | 'signed-out' | 'unavailable'

export interface HomeHistory {
  conversationId: string
  turns: TurnView[]
  nextBefore: string | null
  loading: boolean
  failed: boolean
}

export interface HomeState {
  status: HomeStatus
  snapshot: HomeSnapshotOk | null
  showArchived: boolean
  assistantFilter: string | null
  query: string
  /** null when no search is running; hits otherwise (possibly empty). */
  hits: SearchHit[] | null
  history: HomeHistory | null
  /** One short sentence for the status line after a failed action, else null. */
  notice: string | null
}

export const HOME_SEARCH_LIMIT = 20
export const HOME_SEARCH_MIN = 2

export interface HomeController {
  getState(): HomeState
  subscribe(listener: () => void): () => void
  refresh(): Promise<void>
  open(conversationId: string): Promise<void>
  loadEarlier(): Promise<void>
  markUnread(conversationId: string): Promise<void>
  /** Marks the shown conversation read through its newest loaded turn. */
  markRead(conversationId: string): Promise<void>
  setPinned(conversationId: string, pinned: boolean): Promise<void>
  setArchived(conversationId: string, archived: boolean): Promise<void>
  setShowArchived(on: boolean): void
  setAssistantFilter(assistantId: string | null): void
  search(query: string): Promise<void>
  dispose(): void
}

const FAILED = "Métis couldn't update that. Try again."

export function createHomeController(api: HomeApi): HomeController {
  let state: HomeState = {
    status: 'loading',
    snapshot: null,
    showArchived: false,
    assistantFilter: null,
    query: '',
    hits: null,
    history: null,
    notice: null
  }
  const listeners = new Set<() => void>()
  let disposed = false
  let snapshotSeq = 0
  let searchSeq = 0
  let historySeq = 0
  /**
   * Snapshot turn count last known to be covered by the loaded tip. Null until a read lands on that tip,
   * including when the tail failed or the snapshot moved ahead of the page.
   */
  let syncedTurnCount: number | null = null
  const turnCountOf = (conversationId: string): number | undefined =>
    state.snapshot?.workspace.items.find((item) => item.conversation.id === conversationId)?.conversation.turnCount
  /** Records the snapshot count only when this page's latestSeq and the loaded tip both cover it. */
  const syncCount = (conversationId: string, latestSeq: number, tip: number): void => {
    const count = turnCountOf(conversationId)
    if (count !== undefined && count <= latestSeq && count <= tip) syncedTurnCount = count
  }
  const tailBehind = (conversationId: string, latestSeq: number, tip: number): boolean => {
    const count = turnCountOf(conversationId)
    return latestSeq > tip || (count !== undefined && count > tip)
  }
  const set = (patch: Partial<HomeState>): void => {
    if (disposed) return
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }
  const ok = async (call: Promise<unknown>): Promise<boolean> => {
    try {
      const parsed = MutationResultSchema.safeParse(await call)
      return parsed.success && parsed.data.ok
    } catch {
      return false
    }
  }

  const refresh = async (): Promise<void> => {
    const seq = ++snapshotSeq
    let raw: unknown
    try {
      raw = await api.snapshot()
    } catch {
      raw = null
    }
    if (seq !== snapshotSeq) return // a newer read already answered
    const parsed = HomeSnapshotSchema.safeParse(raw)
    if (!parsed.success) return set({ status: 'unavailable' })
    if (!parsed.data.ok) {
      syncedTurnCount = null
      return set({
        status: parsed.data.reason === 'signed-out' ? 'signed-out' : 'unavailable',
        snapshot: null,
        history: null
      })
    }
    set({ status: 'ready', snapshot: parsed.data })
    // Another entry point (or another window) may have changed the selection: follow main, never the reverse. Only
    // an open in Home itself marks a conversation read; following a selection made elsewhere does not.
    // A higher turn count means the open page is behind History: finish that chat before refresh resolves.
    const selected = parsed.data.workspace.selectedConversationId
    if (!selected) {
      syncedTurnCount = null
      if (state.history) set({ history: null })
      return
    }
    if (seq !== snapshotSeq) return
    const open = state.history
    if (!open || open.conversationId !== selected || open.failed) {
      await loadHistory(selected, false)
      return
    }
    const count = parsed.data.workspace.items.find((i) => i.conversation.id === selected)?.conversation.turnCount
    if (count === undefined || seq !== snapshotSeq) return
    // Null means the open page never finished catching up, including a tail read that failed.
    // An empty page has no cursor, so the next refresh reads the newest page again instead of asking after s0.
    if (syncedTurnCount === null || count > syncedTurnCount) {
      if (!open.loading && open.turns.length === 0) await loadHistory(selected, false)
      else await loadNewer(selected)
    } else if (count < syncedTurnCount) await loadHistory(selected, false)
  }

  /** Reads the newest page of a conversation and marks it read through its newest turn when main says it is unread. */
  const loadHistory = async (conversationId: string, markRead: boolean, attempt = 0): Promise<void> => {
    const seq = ++historySeq
    set({ history: { conversationId, turns: [], nextBefore: null, loading: true, failed: false } })
    let raw: unknown
    try {
      raw = await api.history(conversationId, { limit: HISTORY_PAGE_MAX })
    } catch {
      raw = null
    }
    if (seq !== historySeq) return
    const parsed = HistoryResultSchema.safeParse(raw)
    if (!parsed.success || !parsed.data.ok) {
      return set({ history: { conversationId, turns: [], nextBefore: null, loading: false, failed: true } })
    }
    const { turns, nextBefore, latestSeq } = parsed.data
    set({ history: { conversationId, turns, nextBefore, loading: false, failed: false } })
    const tip = turns[turns.length - 1]?.seq ?? 0
    // The page can lag History, or the snapshot can move while this read is in flight.
    // An empty page has no s<seq> cursor, so the newest page is read once more.
    // A failed tail must not stamp, or the next refresh will not ask again.
    if (tailBehind(conversationId, latestSeq, tip)) {
      if (turns.length > 0) await loadNewer(conversationId)
      else if (attempt < 1) await loadHistory(conversationId, false, attempt + 1)
    } else syncCount(conversationId, latestSeq, tip)
    const item = state.snapshot?.workspace.items.find((i) => i.conversation.id === conversationId)
    const loaded = state.history?.conversationId === conversationId ? state.history.turns : undefined
    const newest = loaded ? loaded[loaded.length - 1] : undefined
    if (markRead && item?.unread && newest && (await ok(api.markRead(conversationId, newest.id)))) await refresh()
  }

  /**
   * Appends turns History has after the newest one already shown. Does not drop earlier pages and does not mark read:
   * catching up a chat that is already open is not a new open.
   */
  const loadNewer = async (conversationId: string): Promise<void> => {
    const existing = state.history
    const newest = existing?.conversationId === conversationId ? existing.turns[existing.turns.length - 1] : undefined
    if (!existing || existing.conversationId !== conversationId || existing.loading || existing.failed || !newest) {
      return
    }
    const seq = ++historySeq
    let pages = 0
    let cursor = newest.seq
    let lastLatestSeq = newest.seq
    while (pages < 40) {
      pages += 1
      if (seq !== historySeq) return
      const h = state.history
      if (!h || h.conversationId !== conversationId) return
      set({ history: { ...h, loading: true } })
      let raw: unknown
      try {
        raw = await api.history(conversationId, { limit: HISTORY_PAGE_MAX, after: `s${cursor}` })
      } catch {
        raw = null
      }
      if (seq !== historySeq) return
      const parsed = HistoryResultSchema.safeParse(raw)
      const current = state.history
      if (!current || current.conversationId !== conversationId) return
      if (!parsed.success || !parsed.data.ok) {
        set({ history: { ...current, loading: false } })
        return
      }
      const extra = parsed.data.turns.filter((turn) => turn.seq > cursor)
      const turns = extra.length > 0 ? [...current.turns, ...extra] : current.turns
      const tip = turns[turns.length - 1]?.seq ?? cursor
      set({ history: { ...current, turns, loading: false, failed: false } })
      const latestSeq = parsed.data.latestSeq
      lastLatestSeq = latestSeq
      // An empty page stops this pass. Stamp only when the loaded tip covers the snapshot count.
      if (extra.length === 0 || !tailBehind(conversationId, latestSeq, tip)) {
        if (latestSeq <= tip) syncCount(conversationId, latestSeq, tip)
        return
      }
      cursor = tip
    }
    const done = state.history
    const endSeq = done?.conversationId === conversationId ? done.turns[done.turns.length - 1]?.seq : undefined
    // Forty pages still short of the snapshot must not count as caught up.
    syncCount(conversationId, lastLatestSeq, endSeq ?? cursor)
  }

  const mutate = async (call: Promise<unknown>): Promise<void> => {
    if (await ok(call)) {
      set({ notice: null })
      await refresh()
    } else set({ notice: FAILED })
  }

  const unsubscribe = api.onChanged(() => void refresh())

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh,
    async open(conversationId) {
      if (!(await ok(api.select(conversationId)))) return set({ notice: FAILED })
      set({ notice: null })
      await loadHistory(conversationId, true)
      await refresh()
    },
    async loadEarlier() {
      const h = state.history
      if (!h || !h.nextBefore || h.loading) return
      const seq = historySeq
      set({ history: { ...h, loading: true } })
      let raw: unknown
      try {
        raw = await api.history(h.conversationId, { limit: HISTORY_PAGE_MAX, before: h.nextBefore })
      } catch {
        raw = null
      }
      if (seq !== historySeq) return
      const parsed = HistoryResultSchema.safeParse(raw)
      if (!parsed.success || !parsed.data.ok) return set({ history: { ...h, loading: false }, notice: FAILED })
      set({ history: { ...h, turns: [...parsed.data.turns, ...h.turns], nextBefore: parsed.data.nextBefore } })
    },
    markUnread: (conversationId) => mutate(api.markUnread(conversationId)),
    async markRead(conversationId) {
      const h = state.history
      const newest = h && h.conversationId === conversationId ? h.turns[h.turns.length - 1] : undefined
      if (!newest) return set({ notice: FAILED })
      await mutate(api.markRead(conversationId, newest.id))
    },
    setPinned: (conversationId, pinned) => mutate(api.setPinned('conversation', conversationId, pinned)),
    setArchived: (conversationId, archived) => mutate(api.setArchived(conversationId, archived)),
    setShowArchived: (on) => set({ showArchived: on }),
    setAssistantFilter: (assistantId) => set({ assistantFilter: assistantId }),
    async search(query) {
      const seq = ++searchSeq
      const q = query.trim()
      set({ query })
      if (q.length < HOME_SEARCH_MIN) return set({ hits: null })
      let raw: unknown
      try {
        raw = await api.search(q, { limit: HOME_SEARCH_LIMIT, includeArchived: state.showArchived })
      } catch {
        raw = null
      }
      if (seq !== searchSeq) return
      const parsed = SearchResultSchema.safeParse(raw)
      set({ hits: parsed.success && parsed.data.ok ? parsed.data.hits : [] })
    },
    dispose() {
      disposed = true
      unsubscribe()
      listeners.clear()
    }
  }
}
