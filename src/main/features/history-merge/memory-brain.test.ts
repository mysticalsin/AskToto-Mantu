import { describe, expect, it, vi } from 'vitest'
import { foldMemoryIntoBrain } from './memory-brain'

const item = {
  id: 'ab'.repeat(16),
  kind: 'preference' as const,
  text: 'Use metric units',
  source: 'settings' as const,
  at: 1,
  turnId: null,
  revision: 1,
  expiresAt: null,
  conversation: null
}

interface Mem {
  remember(record: never, meta: never): Promise<boolean>
  rememberFromSettings(text: string): Promise<boolean>
  admitDerived(candidate: never): Promise<boolean>
  correct(id: string, text: string): Promise<boolean>
  delete(id: string): Promise<boolean>
  retrieve(): Promise<{ preferences: never[]; projectContext: never[] }>
  list(): Promise<{ status: string; items: Array<typeof item>; tombstones: number }>
}

function store(over: Partial<Mem> = {}): Mem {
  return {
    remember: over.remember ?? (async () => true),
    rememberFromSettings: over.rememberFromSettings ?? (async () => true),
    admitDerived: over.admitDerived ?? (async () => true),
    correct: over.correct ?? (async () => true),
    delete: over.delete ?? (async () => true),
    retrieve: over.retrieve ?? (async () => ({ preferences: [], projectContext: [] })),
    list: over.list ?? (async () => ({ status: 'ok', items: [item], tombstones: 0 }))
  }
}

/** Lets everything that can move without being released do so. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** A note folder that takes a run's list and answers only when the test says so. */
function heldNotes() {
  const runs: { ids: string[]; release: () => void }[] = []
  const sync = (items: readonly { id: string }[]): Promise<void> =>
    new Promise<void>((release) => void runs.push({ ids: items.map((row) => row.id), release }))
  return { runs, sync }
}

describe('fold memory into brain', () => {
  it('syncs after a sealed write and still returns when the note sync throws', async () => {
    const seen: string[] = []
    const folded = foldMemoryIntoBrain(store(), {
      sync: async (items) => {
        seen.push(items.map((row) => row.id).join(','))
      }
    })
    expect(await folded.remember({} as never, {} as never)).toBe(true)
    expect(seen).toEqual([item.id])

    const failing = foldMemoryIntoBrain(store(), {
      sync: async () => {
        throw new Error('disk')
      }
    })
    expect(await failing.rememberFromSettings('Use metric units')).toBe(true)
    expect(await failing.delete(item.id)).toBe(true)
    const listed = await failing.list()
    expect(listed.status).toBe('ok')
  })

  it('does not sync a list that is unavailable', async () => {
    let calls = 0
    const list = vi.fn(async () => ({ status: 'unavailable', items: [], tombstones: 0 }))
    const folded = foldMemoryIntoBrain(store({ list }), {
      sync: async () => {
        calls += 1
      }
    })
    expect((await folded.list()).status).toBe('unavailable')
    // The notes are looked after behind the answer: wait for that run before saying it wrote nothing.
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await settle()
    expect(calls).toBe(0)
  })

  it('answers a question although the notes are never written', async () => {
    const notes = heldNotes()
    const folded = foldMemoryIntoBrain(store(), { sync: notes.sync })
    const retrieved = vi.fn()
    const listed = vi.fn()
    void folded.retrieve().then(retrieved)
    void folded.list().then(listed)
    await vi.waitFor(() => {
      expect(retrieved).toHaveBeenCalledWith({ preferences: [], projectContext: [] })
      expect(listed).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok' }))
    })
  })

  it.each([
    ['remember', (m: Mem) => m.remember({} as never, {} as never)],
    ['correct', (m: Mem) => m.correct(item.id, 'Use imperial units')],
    ['delete', (m: Mem) => m.delete(item.id)]
  ])('%s returns only once its note is written', async (_name, change) => {
    const notes = heldNotes()
    const folded = foldMemoryIntoBrain(store(), { sync: notes.sync })
    const done = vi.fn()
    void change(folded).then(done)
    await vi.waitFor(() => expect(notes.runs).toHaveLength(1))
    await settle()
    expect(done).not.toHaveBeenCalled()
    notes.runs[0].release()
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith(true))
  })

  it('five questions during one run cause one more run, not five', async () => {
    const notes = heldNotes()
    const folded = foldMemoryIntoBrain(store(), { sync: notes.sync })
    void folded.retrieve()
    await vi.waitFor(() => expect(notes.runs).toHaveLength(1))
    for (let i = 0; i < 5; i++) void folded.retrieve()
    await settle()
    expect(notes.runs).toHaveLength(1)
    notes.runs[0].release()
    await vi.waitFor(() => expect(notes.runs).toHaveLength(2))
    notes.runs[1].release()
    await settle()
    expect(notes.runs).toHaveLength(2)
  })

  it('a memory deleted while a run is under way is not written back', async () => {
    const rows = [item]
    const notes = heldNotes()
    const folded = foldMemoryIntoBrain(
      store({
        list: async () => ({ status: 'ok', items: [...rows], tombstones: 0 }),
        delete: async () => {
          rows.length = 0
          return true
        }
      }),
      { sync: notes.sync }
    )
    void folded.retrieve()
    await vi.waitFor(() => expect(notes.runs).toHaveLength(1))
    // This question's run is queued while the memory is still there; it must not keep that list.
    void folded.retrieve()
    await settle()
    const deleted = folded.delete(item.id)
    await settle()
    expect(notes.runs).toHaveLength(1)
    notes.runs[0].release()
    await vi.waitFor(() => expect(notes.runs).toHaveLength(2))
    expect(notes.runs[1].ids).toEqual([])
    notes.runs[1].release()
    expect(await deleted).toBe(true)
    await settle()
    expect(notes.runs).toHaveLength(2)
  })

  it.each(['sync', 'pinned'])('a %s that throws at once breaks neither the call nor the next run', async (which) => {
    let broken = true
    const synced = vi.fn()
    const fail = (): void => {
      if (broken) throw new Error('disk')
    }
    const folded = foldMemoryIntoBrain(store(), {
      sync: (items) => {
        if (which === 'sync') fail()
        synced(items.length)
        return Promise.resolve()
      },
      pinned: (run) => {
        if (which === 'pinned') fail()
        return run()
      }
    })
    expect(await folded.remember({} as never, {} as never)).toBe(true)
    expect((await folded.list()).status).toBe('ok')
    await settle()
    expect(synced).not.toHaveBeenCalled()
    broken = false
    expect(await folded.delete(item.id)).toBe(true)
    expect(synced).toHaveBeenCalledWith(1)
  })

  it('writes the notes inside the account pin when there is one', async () => {
    let pinned = false
    const seen: boolean[] = []
    const folded = foldMemoryIntoBrain(store(), {
      sync: async () => void seen.push(pinned),
      pinned: async (run) => {
        pinned = true
        await run()
        pinned = false
      }
    })
    await folded.remember({} as never, {} as never)
    expect(seen).toEqual([true])
  })
})
