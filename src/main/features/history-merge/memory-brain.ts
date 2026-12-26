/**
 * After a sealed memory write succeeds, fold the list into brain notes.
 * A note sync that throws still returns the sealed result.
 *
 * Every question reads the memory, several times. Writing the notes lists the whole meetings folder, so a read only asks
 * for it and does not wait.
 */
import type { MemoryNoteItem } from './memory-notes'

export interface MemoryBrainSink {
  sync(items: readonly MemoryNoteItem[]): Promise<void>
  /** Holds a run to the account it started under: the notes are written after the answer, when another may be open. */
  pinned?(run: () => Promise<void>): Promise<void>
}

interface MemoryList {
  status: string
  items: ReadonlyArray<{ id: string; kind: string; text: string }>
}

/** The sealed store methods this fold wraps. Kept local so this feature does not import another feature. */
interface MemoryPort {
  remember(record: never, meta: never): Promise<boolean>
  rememberFromSettings(text: string): Promise<boolean>
  admitDerived(candidate: never): Promise<boolean>
  correct(id: string, text: string): Promise<boolean>
  delete(id: string): Promise<boolean>
  retrieve(): Promise<unknown>
  list(): Promise<MemoryList>
}

export function foldMemoryIntoBrain<S extends MemoryPort>(store: S, sink: MemoryBrainSink): S {
  const write = async (): Promise<void> => {
    const listed = await store.list()
    if (listed.status !== 'ok') return
    await sink.sync(listed.items.map((item) => ({ id: item.id, kind: item.kind, text: item.text })))
  }
  // One run at a time, each from the list as it is at its own turn: an older list would bring back the note of a memory
  // that was deleted meanwhile. Whoever asks before that turn shares it.
  let last: Promise<void> = Promise.resolve()
  let next: Promise<void> | null = null
  const publish = (): Promise<void> => {
    next ??= last = last
      .then(() => {
        next = null
        return sink.pinned ? sink.pinned(write) : write()
      })
      .catch(() => undefined)
    return next
  }
  const after = async <T>(wrote: Promise<T>): Promise<T> => {
    const result = await wrote
    await publish()
    return result
  }
  const beside = async <T>(read: Promise<T>): Promise<T> => {
    const result = await read
    void publish()
    return result
  }
  return {
    ...store,
    remember: (record, meta) => after(store.remember(record, meta)),
    rememberFromSettings: (text) => after(store.rememberFromSettings(text)),
    admitDerived: (candidate) => after(store.admitDerived(candidate)),
    correct: (id, text) => after(store.correct(id, text)),
    delete: (id) => after(store.delete(id)),
    retrieve: () => beside(store.retrieve()),
    list: () => beside(store.list())
  } as S
}
