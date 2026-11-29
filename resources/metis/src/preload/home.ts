import { contextBridge, ipcRenderer } from 'electron'

/**
 * Preload for the Home window (G51): it reaches the `home:*` channels and nothing else of the overlay's API. Every
 * reply is returned as `unknown`; the Home renderer validates it against the shared contract before it shows anything.
 *
 * Channel names are string literals ON PURPOSE (they equal HOME_IPC in @shared/home, pinned by a test): a value import
 * shared with the main preload would make Rollup split a chunk, and a sandboxed preload cannot require() secondary
 * chunks. Main checks every call against the Home window's own top frame, so this file is not the trust boundary.
 */
const invoke = (channel: string, payload?: unknown): Promise<unknown> => ipcRenderer.invoke(channel, payload)

const api = {
  snapshot: (): Promise<unknown> => invoke('home:snapshot'),
  select: (conversationId: string | null): Promise<unknown> => invoke('home:select', { conversationId }),
  markRead: (conversationId: string, throughTurnId: string): Promise<unknown> =>
    invoke('home:markRead', { conversationId, throughTurnId }),
  markUnread: (conversationId: string): Promise<unknown> => invoke('home:markUnread', { conversationId }),
  setArchived: (conversationId: string, archived: boolean): Promise<unknown> =>
    invoke('home:setArchived', { conversationId, archived }),
  setPinned: (kind: 'conversation' | 'assistant', id: string, pinned: boolean): Promise<unknown> =>
    invoke('home:setPinned', { kind, id, pinned }),
  search: (query: string, options: { limit: number; includeArchived?: boolean }): Promise<unknown> =>
    invoke('home:search', {
      query,
      limit: options.limit,
      ...(options.includeArchived === undefined ? {} : { includeArchived: options.includeArchived })
    }),
  history: (conversationId: string, options: { limit: number; before?: string; after?: string }): Promise<unknown> =>
    invoke('home:history', {
      conversationId,
      limit: options.limit,
      ...(options.before === undefined ? {} : { before: options.before }),
      ...(options.after === undefined ? {} : { after: options.after })
    }),
  onChanged(listener: () => void): () => void {
    const handler = (): void => listener()
    ipcRenderer.on('home:changed', handler)
    return () => ipcRenderer.removeListener('home:changed', handler)
  }
}

export type HomePreloadApi = typeof api

contextBridge.exposeInMainWorld('metisHome', api)
