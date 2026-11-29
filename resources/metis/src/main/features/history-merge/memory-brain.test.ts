import { describe, expect, it } from 'vitest'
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
    const folded = foldMemoryIntoBrain(
      store({ list: async () => ({ status: 'unavailable', items: [], tombstones: 0 }) }),
      {
        sync: async () => {
          calls += 1
        }
      }
    )
    expect((await folded.list()).status).toBe('unavailable')
    expect(calls).toBe(0)
  })
})
