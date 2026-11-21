import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SpeakerSessionPrint } from '../../speaker-id-types'
import {
  MEETING_PRINTS_MAX_MEETINGS,
  MEETING_PRINTS_TTL_MS,
  createMeetingPrintsStore,
  type MeetingPrintsStore
} from './meeting-prints'

// A reversible stand-in for the app cipher: base64 of the reversed text is never valid JSON.
const seal = {
  encrypt: (text: string): Buffer => Buffer.from(Buffer.from(text, 'utf8').reverse().toString('base64')),
  decrypt: (buf: Buffer): string => Buffer.from(Buffer.from(buf.toString(), 'base64').reverse()).toString('utf8')
}

let dir: string
let path: string
let now: number
let enabled: boolean
let store: MeetingPrintsStore

function vector(seed: number, length = 512): Float32Array {
  const v = new Float32Array(length)
  for (let i = 0; i < length; i++) v[i] = Math.sin(seed * 31 + i) / 3
  return v
}
const prints = (seed = 1): SpeakerSessionPrint[] => [
  { label: 'Speaker 1', windows: 2, embeddings: [vector(seed), vector(seed + 1)] },
  { label: 'Speaker 2', windows: 1, embeddings: [vector(seed + 2)] }
]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'meeting-prints-'))
  path = join(dir, 'voiceprint-meetings.bin')
  now = 1_700_000_000_000
  enabled = true
  store = createMeetingPrintsStore({ path: () => path, seal, enabled: () => enabled, now: () => now })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('meeting prints store', () => {
  it('writes nothing while saving voiceprints is off', async () => {
    enabled = false
    await expect(store.put('a.md', prints())).resolves.toBe(false)
    expect(existsSync(path)).toBe(false)
  })

  it('writes nothing for a meeting that has no embeddings', async () => {
    await expect(store.put('a.md', [{ label: 'Speaker 1', windows: 0, embeddings: [] }])).resolves.toBe(false)
    expect(existsSync(path)).toBe(false)
  })

  it('round-trips 512-dim vectors bit for bit', async () => {
    const original = prints()
    await expect(store.put('a.md', original)).resolves.toBe(true)
    const back = await store.get('a.md')
    expect(back).toHaveLength(2)
    expect(back?.[0].label).toBe('Speaker 1')
    expect(back?.[0].windows).toBe(2)
    for (const [i, print] of original.entries()) {
      for (const [j, v] of print.embeddings.entries()) {
        const got = back?.[i].embeddings[j]
        expect(got).toHaveLength(512)
        expect(Buffer.from(got!.buffer, got!.byteOffset, got!.byteLength).equals(Buffer.from(v.buffer))).toBe(true)
      }
    }
    expect(await store.get('missing.md')).toBeNull()
  })

  it('keeps the file sealed: it is not valid JSON in clear', async () => {
    await store.put('a.md', prints())
    expect(existsSync(path)).toBe(true)
    const raw = readFileSync(path, 'utf8')
    expect(() => JSON.parse(raw)).toThrow()
    expect(raw).not.toContain('Speaker 1')
  })

  it('evicts the oldest meeting when the 21st arrives', async () => {
    for (let i = 0; i < MEETING_PRINTS_MAX_MEETINGS + 1; i++) {
      now += 1000
      await store.put(`m${i}.md`, prints(i))
    }
    expect(await store.get('m0.md')).toBeNull()
    expect(await store.get('m1.md')).not.toBeNull()
    expect(await store.get(`m${MEETING_PRINTS_MAX_MEETINGS}.md`)).not.toBeNull()
  })

  it('does not return an entry older than 14 days and drops it on the next write', async () => {
    await store.put('old.md', prints())
    now += MEETING_PRINTS_TTL_MS + 1
    expect(await store.get('old.md')).toBeNull()
    await store.put('new.md', prints(5))
    now -= MEETING_PRINTS_TTL_MS // an earlier clock would show the old entry if it were still stored
    expect(await store.get('old.md')).toBeNull()
    expect(await store.get('new.md')).not.toBeNull()
  })

  it('reads a corrupt file as empty without throwing, and the next put replaces it', async () => {
    writeFileSync(path, 'not a sealed file')
    expect(await store.get('a.md')).toBeNull()
    await expect(store.put('a.md', prints())).resolves.toBe(true)
    expect(await store.get('a.md')).not.toBeNull()
  })

  it('replaces the entry when the same meeting is put again', async () => {
    await store.put('a.md', prints(1))
    await store.put('a.md', [{ label: 'Speaker 9', windows: 1, embeddings: [vector(9)] }])
    expect((await store.get('a.md'))?.map((p) => p.label)).toEqual(['Speaker 9'])
  })

  it('consume drops one label, and the file when it was the last', async () => {
    await store.put('a.md', prints())
    await store.consume('a.md', 'Speaker 1')
    expect((await store.get('a.md'))?.map((p) => p.label)).toEqual(['Speaker 2'])
    await store.consume('a.md', 'Speaker 2')
    expect(await store.get('a.md')).toBeNull()
    expect(existsSync(path)).toBe(false)
  })

  it('clear removes the file', async () => {
    await store.put('a.md', prints())
    expect(existsSync(path)).toBe(true)
    await store.clear()
    expect(existsSync(path)).toBe(false)
    await expect(store.clear()).resolves.toBeUndefined()
  })

  it('removes the file when read while the feature is off', async () => {
    await store.put('a.md', prints())
    enabled = false
    expect(await store.get('a.md')).toBeNull()
    expect(existsSync(path)).toBe(false)
  })

  it('drop forgets one meeting and keeps the others, and removes the file when it was the last', async () => {
    await store.put('a.md', prints(1))
    await store.put('b.md', prints(2))
    await store.drop('a.md')
    expect(await store.get('a.md')).toBeNull()
    expect(await store.get('b.md')).not.toBeNull()
    await store.drop('b.md')
    expect(existsSync(path)).toBe(false)
    await expect(store.drop('b.md')).resolves.toBeUndefined()
  })

  it('relabel renames one label of one meeting and leaves the rest alone', async () => {
    await store.put('a.md', prints(1))
    await store.put('b.md', prints(2))
    await store.relabel('a.md', 'Speaker 1', 'Jane Doe')
    expect((await store.get('a.md'))?.map((p) => p.label)).toEqual(['Jane Doe', 'Speaker 2'])
    expect((await store.get('b.md'))?.map((p) => p.label)).toEqual(['Speaker 1', 'Speaker 2'])
    await expect(store.relabel('a.md', 'Nobody', 'X')).resolves.toBeUndefined()
    await expect(store.relabel('missing.md', 'Speaker 1', 'X')).resolves.toBeUndefined()
  })

  it('prune takes expired meetings off the disk, not only out of the answer', async () => {
    await store.put('old.md', prints(1))
    now += MEETING_PRINTS_TTL_MS - 1000
    await store.put('fresh.md', prints(2))
    now += 2000 // old.md is now past 14 days, fresh.md is not
    await store.prune()
    now -= MEETING_PRINTS_TTL_MS // an earlier clock would show old.md again if it were still stored
    expect(await store.get('old.md')).toBeNull()
    expect(await store.get('fresh.md')).not.toBeNull()
  })

  it('prune removes the file when every meeting expired', async () => {
    await store.put('old.md', prints(1))
    now += MEETING_PRINTS_TTL_MS + 1
    await store.prune()
    expect(existsSync(path)).toBe(false)
  })

  it('prune removes the file while the feature is off', async () => {
    await store.put('a.md', prints())
    enabled = false
    await store.prune()
    expect(existsSync(path)).toBe(false)
  })

  it('sweep removes the file as soon as the feature is off, and leaves it while on', async () => {
    await store.put('a.md', prints())
    await store.sweep()
    expect(existsSync(path)).toBe(true)
    enabled = false
    await store.sweep()
    expect(existsSync(path)).toBe(false)
    enabled = true
    await expect(store.put('b.md', prints())).resolves.toBe(true) // a later put still works after a sweep
    expect(existsSync(path)).toBe(true)
  })

  it('serialises writers so concurrent puts all land', async () => {
    await Promise.all([store.put('a.md', prints(1)), store.put('b.md', prints(2)), store.put('c.md', prints(3))])
    for (const name of ['a.md', 'b.md', 'c.md']) expect(await store.get(name)).not.toBeNull()
  })
})
