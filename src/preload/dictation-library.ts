import type { IpcRenderer } from 'electron'
import {
  DICTATION_LIBRARY_IPC,
  DictationHistoryListSchema,
  type DictationHistoryList
} from '../shared/dictation-library'
import { DictationMemoryAckSchema, type DictationMemoryAck } from '../shared/dictation-memory'

const REFUSED: DictationMemoryAck = { ok: false, count: 0 }
const UNAVAILABLE: DictationHistoryList = { status: 'unavailable', entries: [] }

/**
 * The My words and History bridge. Every reply from main is validated here and a malformed one is replaced by a
 * content-free fallback, so the renderer only ever sees the contract shapes. There is no call that writes a history entry.
 */
export function createDictationLibraryPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  dictationLibrary: {
    /** Add a word the person typed to My words; `heard` is optionally how it gets misheard. */
    addWord(preferred: string, heard?: string): Promise<DictationMemoryAck>
    listHistory(): Promise<DictationHistoryList>
    removeHistoryEntry(id: string): Promise<DictationMemoryAck>
    clearHistory(): Promise<DictationMemoryAck>
  }
} {
  const ack = async (channel: string, payload?: unknown): Promise<DictationMemoryAck> => {
    try {
      const parsed = DictationMemoryAckSchema.safeParse(await ipc.invoke(channel, payload))
      return parsed.success ? parsed.data : REFUSED
    } catch {
      return REFUSED
    }
  }
  return {
    dictationLibrary: {
      addWord: (preferred, heard) =>
        ack(DICTATION_LIBRARY_IPC.dictionaryAdd, heard === undefined ? { preferred } : { preferred, heard }),
      async listHistory() {
        try {
          const parsed = DictationHistoryListSchema.safeParse(await ipc.invoke(DICTATION_LIBRARY_IPC.historyList))
          return parsed.success ? parsed.data : UNAVAILABLE
        } catch {
          return UNAVAILABLE
        }
      },
      removeHistoryEntry: (id) => ack(DICTATION_LIBRARY_IPC.historyRemove, { id }),
      clearHistory: () => ack(DICTATION_LIBRARY_IPC.historyClear)
    }
  }
}
