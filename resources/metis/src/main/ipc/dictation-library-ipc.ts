import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  DICTATION_LIBRARY_IPC,
  DictionaryAddSchema,
  HistoryRemoveSchema,
  type DictationHistoryList
} from '@shared/dictation-library'
import type { DictationMemoryAck } from '@shared/dictation-memory'
import type { DictationMemory } from '../features/dictation'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface DictationLibraryIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Audited main-window top-frame gate; throws a typed refusal for any other sender. */
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  memory: Pick<DictationMemory, 'dictionaryAdd' | 'historyList' | 'historyRemove' | 'historyClear'>
}

const REFUSED: DictationMemoryAck = { ok: false, count: 0 }
const UNAVAILABLE: DictationHistoryList = { status: 'unavailable', entries: [] }

/**
 * The renderer's seam to My words and the dictation History. Every channel sits behind the main-window top-frame sender
 * gate and a signed-in check, validates its payload strictly and answers with a typed, content-free fallback instead of
 * an error: a refusal never says why and never echoes text. A renderer can add a word the person typed and delete
 * history; it cannot write a history entry.
 */
export function registerDictationLibraryIpc(deps: DictationLibraryIpcDependencies): void {
  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: `dictation.library.${surface}`,
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return deps.requireAuth()
  }
  const settle = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await work()
    } catch {
      return fallback
    }
  }

  deps.ipcMain.handle(DICTATION_LIBRARY_IPC.dictionaryAdd, async (event, raw): Promise<DictationMemoryAck> => {
    const signedIn = guard(event, 'dictionaryAdd')
    const parsed = DictionaryAddSchema.safeParse(raw)
    return signedIn && parsed.success ? settle(() => deps.memory.dictionaryAdd(parsed.data), REFUSED) : REFUSED
  })
  deps.ipcMain.handle(
    DICTATION_LIBRARY_IPC.historyList,
    async (event): Promise<DictationHistoryList> =>
      guard(event, 'historyList') ? settle(() => deps.memory.historyList(), UNAVAILABLE) : UNAVAILABLE
  )
  deps.ipcMain.handle(DICTATION_LIBRARY_IPC.historyRemove, async (event, raw): Promise<DictationMemoryAck> => {
    const signedIn = guard(event, 'historyRemove')
    const parsed = HistoryRemoveSchema.safeParse(raw)
    return signedIn && parsed.success ? settle(() => deps.memory.historyRemove(parsed.data), REFUSED) : REFUSED
  })
  deps.ipcMain.handle(
    DICTATION_LIBRARY_IPC.historyClear,
    async (event): Promise<DictationMemoryAck> =>
      guard(event, 'historyClear') ? settle(() => deps.memory.historyClear(), REFUSED) : REFUSED
  )
}
