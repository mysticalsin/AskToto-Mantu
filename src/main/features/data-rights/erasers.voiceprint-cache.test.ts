/** SEC-A3-N1: an erase must also drop the cached decrypted voiceprint list, or the next enrollment re-saves erased profiles. */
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

const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => Buffer.from(buf.toString('utf8').slice(6), 'base64').reverse().toString('utf8')
}
const extractor = {
  compute: async (samples: Float32Array): Promise<Float32Array | null> => {
    const v = new Float32Array(8)
    v[Math.round(samples[0])] = 1
    v[7] = 0.1
    return v
  }
}
const win = (axis: number): Float32Array => Float32Array.from([axis, 0.5, 0.5])

function setup() {
  const user = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-vp-')))
  roots.push(user)
  mkdirSync(join(user, 'meetings'), { recursive: true })
  writeFileSync(
    join(user, 'voiceprints.json'),
    JSON.stringify({ version: 1, profiles: [{ name: 'Alice A', centroid: [0, 1, 0, 0, 0, 0, 0, 0.1], samples: 1 }] })
  )
  const id = createSpeakerId({
    createExtractor: () => extractor,
    storePath: () => join(user, 'voiceprints.json'),
    seal: testSeal,
    canSaveVoiceprints: () => true
  })
  const host = { userData: () => user, partitionId: () => 'legacy', brainRoot: () => join(user, 'meetings', '.brain') }
  return { user, id, host: host as unknown as ErasureHost }
}

async function saveOperator(id: ReturnType<typeof createSpeakerId>): Promise<void> {
  for (let i = 0; i < 3; i++) await id.observeOperatorWindow(win(4))
  id.resetSession()
}
const onDisk = (user: string): Array<{ name: string }> =>
  JSON.parse(testSeal.decrypt(readFileSync(join(user, 'voiceprints.bin')))).profiles

describe('voiceprint erasure drops the in-memory list', () => {
  it('the inventory eraser: a saved person is not resurrected by the next operator save', async () => {
    const { user, id, host } = setup()
    expect(id.listProfiles()).toEqual([{ name: 'Alice A', samples: 1 }])
    const result = await createProductionErasers(host).voiceprints?.erase()
    expect(result?.outcome).toBe('erased')
    expect(existsSync(join(user, 'voiceprints.bin'))).toBe(false)
    expect(id.listProfiles()).toEqual([])
    await saveOperator(id)
    expect(onDisk(user).map((p) => p.name)).toEqual(['__operator__'])
  })

  it('the delete-all residue flow does the same', async () => {
    const { user, id, host } = setup()
    expect(id.listProfiles()).toEqual([{ name: 'Alice A', samples: 1 }])
    expect(await eraseDeleteAllResidue(host)).toEqual({ ok: true, failed: [] })
    expect(id.listProfiles()).toEqual([])
    await saveOperator(id)
    expect(onDisk(user).map((p) => p.name)).toEqual(['__operator__'])
  })
})
