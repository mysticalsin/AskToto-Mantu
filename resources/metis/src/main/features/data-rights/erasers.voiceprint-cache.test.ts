/** SEC-A3-N1: an erase must also drop the cached decrypted voiceprint store, or the next write re-saves erased voices. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSpeakerId } from '../../speaker-id'
import { createProductionErasers, eraseDeleteAllResidue, type ErasureHost } from './erasers'

vi.mock('electron')

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const SHA = 'd'.repeat(64)
const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => Buffer.from(buf.toString('utf8').slice(6), 'base64').reverse().toString('utf8')
}
const voice = (axis: number): number[] => {
  const v = new Array<number>(8).fill(0)
  v[axis] = 1
  v[7] = 0.1
  return v
}
const extractor = {
  compute: async (samples: Float32Array): Promise<Float32Array | null> =>
    Float32Array.from(voice(Math.round(samples[0])))
}
const win = (axis: number): Float32Array => Float32Array.from([axis, 0.5, 0.5])

function setup() {
  const user = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-vp-')))
  roots.push(user)
  mkdirSync(join(user, 'meetings'), { recursive: true })
  const legacy = [
    { id: 'legacy-1', label: 'Alice A', decision: 'keep', centroid: voice(1), samples: 1, modelSha: SHA, dim: 8 }
  ]
  writeFileSync(join(user, 'voiceprints.bin'), testSeal.encrypt(JSON.stringify({ version: 2, owner: null, legacy })))
  const id = createSpeakerId({
    createExtractor: () => extractor,
    storePath: () => join(user, 'voiceprints.json'),
    seal: testSeal,
    ownerVoiceConsented: () => true,
    modelSha: async () => SHA
  })
  const host = { userData: () => user, partitionId: () => 'legacy', brainRoot: () => join(user, 'meetings', '.brain') }
  return { user, id, host: host as unknown as ErasureHost }
}
const onDisk = (user: string): { owner: { centroid: number[] } | null; legacy: Array<{ label: string }> } =>
  JSON.parse(testSeal.decrypt(readFileSync(join(user, 'voiceprints.bin'))))

/** The consenting owner is the only mic voice of a meeting: the owner's print is learned at close. */
async function learnOwner(id: ReturnType<typeof setup>['id'], axis: number): Promise<void> {
  id.createSession('live:own')
  for (let i = 0; i < 3; i++) await id.observeSessionOperatorWindow('live:own', win(axis), 'live')
  id.snapshotSession('live:own')
}

describe('voiceprint erasure drops the in-memory store', () => {
  it('the inventory eraser: a kept voice, erase, learn the owner leaves exactly the owner on disk', async () => {
    const { user, id, host } = setup()
    expect(id.listProfiles()).toEqual([{ name: 'Alice A', samples: 1 }])
    const result = await createProductionErasers(host).voiceprints?.erase()
    expect(result?.outcome).toBe('erased')
    expect(existsSync(join(user, 'voiceprints.bin'))).toBe(false)
    expect(id.listProfiles()).toEqual([])
    await learnOwner(id, 2)
    expect(onDisk(user).legacy).toEqual([])
    expect(onDisk(user).owner?.centroid[2]).toBe(1)
  })

  it('the delete-all residue flow does the same', async () => {
    const { user, id, host } = setup()
    expect(id.listProfiles()).toEqual([{ name: 'Alice A', samples: 1 }])
    expect(await eraseDeleteAllResidue(host)).toEqual({ ok: true, failed: [] })
    expect(id.listProfiles()).toEqual([])
    await learnOwner(id, 2)
    expect(onDisk(user).legacy).toEqual([])
    expect(onDisk(user).owner?.centroid[2]).toBe(1)
  })
})
