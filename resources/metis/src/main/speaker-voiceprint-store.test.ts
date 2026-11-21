import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVoiceprintStore, type StoredPrint } from './speaker-voiceprint-store'

const SHA = '1'.repeat(64)
const seal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => {
    const s = buf.toString('utf8')
    if (!s.startsWith('SEAL1:')) throw new Error('not sealed')
    return Buffer.from(s.slice(6), 'base64').reverse().toString('utf8')
  }
}
const print = (over: Partial<StoredPrint> = {}): StoredPrint => ({
  centroid: [0, 1, 0, 0],
  samples: 3,
  modelSha: SHA,
  dim: 4,
  ...over
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'voiceprint-store-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const clearPath = (): string => join(dir, 'voiceprints.json')
const sealedPath = (): string => join(dir, 'voiceprints.bin')

function makeStore(over: { modelSha?: () => Promise<string | null>; encrypt?: (text: string) => Buffer } = {}) {
  const audit = vi.fn()
  const warn = vi.fn()
  const store = createVoiceprintStore({
    path: clearPath,
    seal: { encrypt: over.encrypt ?? seal.encrypt, decrypt: seal.decrypt },
    modelSha: over.modelSha ?? (async () => SHA),
    audit,
    warn
  })
  return { store, audit, warn }
}

const v1 = JSON.stringify({
  version: 1,
  profiles: [
    { name: 'Jane Doe', centroid: [0, 0, 1, 0], samples: 4 },
    { name: '__operator__', centroid: [1, 0, 0, 0], samples: 6 }
  ]
})
/** The sealed store as it is on disk; version 0 when there is none. */
const opened = (): { version: number; owner: unknown; legacy: Array<Record<string, unknown>> } =>
  existsSync(sealedPath())
    ? JSON.parse(seal.decrypt(readFileSync(sealedPath())))
    : { version: 0, owner: undefined, legacy: [] }

describe('the voiceprint store', () => {
  it('starts empty: no owner, no legacy voices, nothing written', async () => {
    const { store } = makeStore()
    await store.ready()
    expect(store.load()).toEqual({ version: 2, owner: null, legacy: [] })
    expect(readdirSync(dir)).toEqual([])
  })

  it('keeps the owner print sealed: the file never shows a vector, and a new store reads it back', async () => {
    const { store, audit } = makeStore()
    store.setOwner(print())
    expect(existsSync(sealedPath())).toBe(true)
    expect(readFileSync(sealedPath(), 'utf8')).not.toContain('centroid')
    expect(existsSync(clearPath())).toBe(false)
    const again = makeStore().store
    await again.ready()
    expect(again.load().owner).toEqual(print())
    expect(audit).toHaveBeenCalledWith('voiceprint.owner', { action: 'learned' })
  })

  it('deleting the owner print writes the empty owner and audits the deletion without any vector', () => {
    const { store, audit } = makeStore()
    store.setOwner(print())
    store.setOwner(null)
    expect(opened().owner).toBeNull()
    expect(audit).toHaveBeenLastCalledWith('voiceprint.owner', { action: 'deleted' })
  })

  it('moves the sealed list of version 1 to pending legacy voices, the operator labelled, atomically', async () => {
    writeFileSync(sealedPath(), seal.encrypt(v1))
    const { store, audit } = makeStore()
    await store.ready()
    const data = store.load()
    expect(data.owner).toBeNull()
    expect(data.legacy.map((p) => [p.id, p.label, p.decision, p.samples, p.modelSha, p.dim])).toEqual([
      ['legacy-1', 'Jane Doe', 'pending', 4, SHA, 4],
      ['legacy-operator', 'Your own voice (earlier version)', 'pending', 6, SHA, 4]
    ])
    expect(opened().version).toBe(2)
    expect(readdirSync(dir)).toEqual(['voiceprints.bin']) // no temp file is left behind
    expect(audit).toHaveBeenCalledWith('voiceprint.migration', { decision: 'pending', count: 2 })
  })

  it('moves the clear store of the first version once, and removes the clear file', async () => {
    writeFileSync(clearPath(), v1)
    const { store } = makeStore()
    await store.ready()
    expect(store.load().legacy).toHaveLength(2)
    expect(existsSync(clearPath())).toBe(false)
    expect(opened().version).toBe(2)
  })

  it('keeps the clear file when it cannot be sealed, and still lists the voices', async () => {
    writeFileSync(clearPath(), v1)
    const { store, warn } = makeStore({
      encrypt: () => {
        throw new Error('no key')
      }
    })
    await store.ready()
    expect(store.load().legacy).toHaveLength(2)
    expect(existsSync(clearPath())).toBe(true)
    expect(existsSync(sealedPath())).toBe(false)
    expect(warn).toHaveBeenCalled()
  })

  it('stamps moved voices with the model stamp of that moment, and with none while there is no model', async () => {
    writeFileSync(sealedPath(), seal.encrypt(v1))
    const { store } = makeStore({ modelSha: async () => null })
    await store.ready()
    expect(store.load().legacy.map((p) => p.modelSha)).toEqual(['', ''])
  })

  it('writes nothing while the model stamp is still unknown', () => {
    writeFileSync(sealedPath(), seal.encrypt(v1))
    const { store } = makeStore({ modelSha: () => new Promise<string | null>(() => undefined) })
    expect(store.load().legacy).toHaveLength(2)
    expect(opened().version).toBe(1)
  })

  it('decides one legacy voice at a time: keep marks it, delete removes it, an unknown id answers false', async () => {
    writeFileSync(sealedPath(), seal.encrypt(v1))
    const { store, audit } = makeStore()
    await store.ready()
    expect(store.decideLegacy('legacy-1', 'keep')).toBe(true)
    expect(store.load().legacy.find((p) => p.id === 'legacy-1')?.decision).toBe('keep')
    expect(store.decideLegacy('legacy-operator', 'delete')).toBe(true)
    expect(opened().legacy.map((p) => p.id)).toEqual(['legacy-1'])
    expect(store.decideLegacy('legacy-9', 'keep')).toBe(false)
    // The audit carries the id and the decision only: no label, no vector.
    expect(audit).toHaveBeenCalledWith('voiceprint.migration', { decision: 'keep', id: 'legacy-1' })
    expect(JSON.stringify(audit.mock.calls)).not.toContain('Jane')
  })

  it('forget all removes the owner print and every legacy voice', async () => {
    writeFileSync(sealedPath(), seal.encrypt(v1))
    const { store } = makeStore()
    await store.ready()
    store.setOwner(print())
    store.forgetAll()
    expect(opened()).toMatchObject({ owner: null, legacy: [] })
  })

  it('invalidate makes the next read come from disk', async () => {
    const { store } = makeStore()
    store.setOwner(print())
    rmSync(sealedPath(), { force: true })
    expect(store.load().owner).not.toBeNull()
    store.invalidate()
    expect(store.load().owner).toBeNull()
  })

  it('reads an unreadable sealed file as empty rather than throwing', async () => {
    writeFileSync(sealedPath(), 'not a sealed file')
    const { store } = makeStore()
    await store.ready()
    expect(store.load()).toEqual({ version: 2, owner: null, legacy: [] })
  })
})
