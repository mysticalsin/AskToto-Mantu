/**
 * After a sealed memory write succeeds, fold the list into brain notes.
 * A note sync that throws still returns the sealed result.
 */
import type { MemoryNoteItem } from './memory-notes'

export interface MemoryBrainSink {
  sync(items: readonly MemoryNoteItem[]): Promise<void>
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
  const publish = async (): Promise<void> => {
    const listed = await store.list()
    if (listed.status !== 'ok') return
    await sink.sync(listed.items.map((item) => ({ id: item.id, kind: item.kind, text: item.text })))
  }
  const after = async <T>(wrote: Promise<T>): Promise<T> => {
    const result = await wrote
    await publish().catch(() => undefined)
    return result
  }
  return {
    ...store,
    remember: (record, meta) => after(store.remember(record, meta)),
    rememberFromSettings: (text) => after(store.rememberFromSettings(text)),
    admitDerived: (candidate) => after(store.admitDerived(candidate)),
    correct: (id, text) => after(store.correct(id, text)),
    delete: (id) => after(store.delete(id)),
    retrieve: () => after(store.retrieve()),
    async list() {
      const listed = await store.list()
      if (listed.status === 'ok') {
        const items = listed.items.map((item) => ({ id: item.id, kind: item.kind, text: item.text }))
        await sink.sync(items).catch(() => undefined)
      }
      return listed
    }
  } as S
}
