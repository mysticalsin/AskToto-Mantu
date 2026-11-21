import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createSpeakerId, type SpeakerEnrollmentSnapshot } from './speaker-id'

function embeddingFor(axis: number): Float32Array {
  const embedding = new Float32Array(8)
  embedding[axis] = 1
  embedding[7] = 0.1
  return embedding
}

function windowFor(axis: number): Float32Array {
  return Float32Array.from([axis])
}

const TEST_SHA = 'c'.repeat(64)
/** A reversible stand-in for the app's at-rest cipher. */
const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(text, 'utf8').reverse(),
  decrypt: (buf: Buffer): string => Buffer.from(buf).reverse().toString('utf8')
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-id-session-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** An identifier whose owner has consented and whose Voice memory is on: the most permissive settings, so a test that
 *  still saves or names nobody proves the policy. */
function makeId(
  options: { now?: () => number; compute?: (samples: Float32Array) => Promise<Float32Array | null> } = {}
) {
  return createSpeakerId({
    createExtractor: () => ({
      compute: options.compute ?? (async (samples) => (samples.length ? embeddingFor(Math.round(samples[0])) : null))
    }),
    storePath: () => join(dir, 'voiceprints.json'),
    ownerVoiceConsented: () => true,
    voiceMemoryOn: () => true,
    modelSha: async () => TEST_SHA,
    now: options.now
  })
}

describe('keyed transient speaker sessions', () => {
  it('keeps interleaved live and import clustering independent', async () => {
    const id = makeId()
    expect(id.createSession('live:100')).toBe(true)
    expect(id.createSession('import:job-a')).toBe(true)

    await expect(id.labelSessionWindow('live:100', windowFor(0), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    await expect(id.labelSessionWindow('live:100', windowFor(1), 'live')).resolves.toMatchObject({ name: 'Speaker 2' })
    await expect(id.labelSessionWindow('import:job-a', windowFor(1), 'import')).resolves.toMatchObject({
      name: 'Speaker 1'
    })
    await expect(id.labelSessionWindow('import:job-a', windowFor(0), 'import')).resolves.toMatchObject({
      name: 'Speaker 2'
    })

    expect(id.finalizeSessionByKey('live:100')).toEqual(
      new Map([
        ['Speaker 1', 'Speaker 1'],
        ['Speaker 2', 'Speaker 2']
      ])
    )
    expect(id.finalizeSessionByKey('import:job-a')).toEqual(
      new Map([
        ['Speaker 1', 'Speaker 1'],
        ['Speaker 2', 'Speaker 2']
      ])
    )
  })

  it('treats the explicit key as authoritative across long silence without recycling transcript labels', async () => {
    let time = 10_000
    const id = makeId({ now: () => time })
    expect(id.createSession('import:long-job')).toBe(true)
    for (let i = 0; i < 3; i++) {
      await expect(id.labelSessionWindow('import:long-job', windowFor(0), 'import')).resolves.toMatchObject({
        name: 'Speaker 1'
      })
    }

    time += 30 * 60_000 + 1
    for (let i = 0; i < 3; i++) {
      await expect(id.labelSessionWindow('import:long-job', windowFor(1), 'import')).resolves.toMatchObject({
        name: 'Speaker 2'
      })
    }

    const snapshot = id.snapshotSession('import:long-job')!
    expect(
      id.enrollFromSnapshot(snapshot, [
        { clusterLabel: 'Speaker 1', name: 'Alice' },
        { clusterLabel: 'Speaker 2', name: 'Bob' }
      ])
    ).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('same-key replacement revokes old label and operator continuations', async () => {
    const pending: Array<(embedding: Float32Array) => void> = []
    let calls = 0
    const id = makeId({
      compute: async (samples) => {
        calls++
        if (calls <= 2)
          return new Promise<Float32Array>((resolve) => {
            pending.push(resolve)
          })
        return embeddingFor(Math.round(samples[0]))
      }
    })
    expect(id.createSession('live:100')).toBe(true)
    const staleLabel = id.labelSessionWindow('live:100', windowFor(0), 'live')
    const staleOperator = id.labelSessionMicWindow('live:100', windowFor(0), 'live')
    await Promise.resolve()

    expect(id.createSession('live:100')).toBe(true)
    for (const resolve of pending) resolve(embeddingFor(0))

    await expect(staleLabel).resolves.toBeNull()
    await expect(staleOperator).resolves.toBeNull()
    await expect(id.labelSessionWindow('live:100', windowFor(1), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
  })

  it('dispose and snapshot each revoke an exact pending continuation', async () => {
    const pending: Array<(embedding: Float32Array) => void> = []
    let calls = 0
    const id = makeId({
      compute: async (samples) => {
        calls++
        if (calls >= 4)
          return new Promise<Float32Array>((resolve) => {
            pending.push(resolve)
          })
        return embeddingFor(Math.round(samples[0]))
      }
    })

    expect(id.createSession('live:dispose')).toBe(true)
    calls = 3
    const disposed = id.labelSessionWindow('live:dispose', windowFor(4), 'live')
    expect(id.disposeSession('live:dispose')).toBe(true)
    pending.shift()!(embeddingFor(4))
    await expect(disposed).resolves.toBeNull()

    calls = 0
    expect(id.createSession('live:snapshot')).toBe(true)
    for (let i = 0; i < 3; i++) await id.labelSessionWindow('live:snapshot', windowFor(2), 'live')
    const late = id.labelSessionWindow('live:snapshot', windowFor(5), 'live')
    await Promise.resolve()
    const snapshot = id.snapshotSession('live:snapshot')!
    pending.shift()!(embeddingFor(5))
    await expect(late).resolves.toBeNull()
    expect(
      id.enrollFromSnapshot(snapshot, [
        { clusterLabel: 'Speaker 1', name: 'Retained' },
        { clusterLabel: 'Speaker 2', name: 'Late' }
      ])
    ).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('rejects unsafe keys and refuses a fifth live session without evicting active work', async () => {
    const compute = vi.fn(async (samples: Float32Array) => embeddingFor(Math.round(samples[0])))
    const id = makeId({ compute })
    for (const key of ['', '   ', 'bad\nkey', 'x'.repeat(161)]) {
      expect(id.createSession(key)).toBe(false)
      await expect(id.labelSessionWindow(key, windowFor(0), 'live')).resolves.toBeNull()
    }
    await expect(id.labelSessionWindow('import:missing', windowFor(0), 'import')).resolves.toBeNull()
    for (let i = 0; i < 4; i++) expect(id.createSession(`import:${i}`)).toBe(true)
    expect(id.createSession('import:overflow')).toBe(false)
    await expect(id.labelSessionWindow('import:overflow', windowFor(0), 'import')).resolves.toBeNull()
    await expect(id.labelSessionWindow('import:0', windowFor(0), 'import')).resolves.toMatchObject({
      name: 'Speaker 1'
    })
    expect(compute).toHaveBeenCalledTimes(1)

    expect(id.disposeSession('import:1')).toBe(true)
    expect(id.createSession('import:overflow')).toBe(true)
  })

  it('hands out a one-shot identity token that enrols nobody (ISSUES 12:03, 12:06)', async () => {
    const id = makeId()
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 3; i++) {
      await id.labelSessionWindow('live:100', windowFor(2), 'live')
    }

    const snapshot = id.snapshotSession('live:100')
    expect(snapshot).not.toBeNull()
    await expect(id.labelSessionWindow('live:100', windowFor(2), 'live')).resolves.toBeNull()
    expect(id.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])).toBe(0)
    expect(id.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: 'Wrong retry' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])

    const forged = {} as SpeakerEnrollmentSnapshot
    expect(id.enrollFromSnapshot(forged, [{ clusterLabel: 'Speaker 1', name: 'Forged' }])).toBe(0)
  })

  it('revokes a closed snapshot if its exact session key is explicitly reused', async () => {
    const id = makeId()
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 3; i++) await id.labelSessionWindow('live:100', windowFor(2), 'live')
    const snapshot = id.snapshotSession('live:100')!

    expect(id.createSession('live:100')).toBe(true)
    expect(id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: 'Stale meeting' }])).toBe(0)
  })

  it('revokes the oldest fifth snapshot and lazily expires snapshots after 30 minutes', async () => {
    let time = 10_000
    const id = makeId({ now: () => time })
    const snapshots: SpeakerEnrollmentSnapshot[] = []
    for (let i = 0; i < 5; i++) {
      expect(id.createSession(`import:${i}`)).toBe(true)
      for (let n = 0; n < 3; n++) await id.labelSessionWindow(`import:${i}`, windowFor(i), 'import')
      snapshots.push(id.snapshotSession(`import:${i}`)!)
    }

    expect(id.enrollFromSnapshot(snapshots[0], [{ clusterLabel: 'Speaker 1', name: 'Evicted' }])).toBe(0)
    expect(id.enrollFromSnapshot(snapshots[1], [{ clusterLabel: 'Speaker 1', name: 'Retained' }])).toBe(0)

    time += 30 * 60_000 + 1
    expect(id.enrollFromSnapshot(snapshots[4], [{ clusterLabel: 'Speaker 1', name: 'Expired' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('global discard revokes all keyed continuations and snapshots and frees capacity', async () => {
    const pending: Array<(embedding: Float32Array) => void> = []
    const id = makeId({
      compute: () =>
        new Promise<Float32Array>((resolve) => {
          pending.push(resolve)
        })
    })
    for (let i = 0; i < 4; i++) expect(id.createSession(`live:${i}`)).toBe(true)
    const stale = id.labelSessionWindow('live:0', windowFor(0), 'live')
    await Promise.resolve()
    id.discardSession()
    pending.shift()!(embeddingFor(0))

    await expect(stale).resolves.toBeNull()
    expect(id.createSession('live:fresh')).toBe(true)

    const complete = makeId()
    expect(complete.createSession('import:a')).toBe(true)
    for (let i = 0; i < 3; i++) await complete.labelSessionWindow('import:a', windowFor(1), 'import')
    const snapshot = complete.snapshotSession('import:a')!
    complete.discardSession()
    expect(complete.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: 'Revoked' }])).toBe(0)
  })

  it('shares one extractor and voice repository across isolated sessions', async () => {
    const createExtractor = vi.fn(() => ({
      compute: async (samples: Float32Array) => embeddingFor(Math.round(samples[0]))
    }))
    const jane = { id: 'legacy-1', label: 'Jane Doe', decision: 'pending', samples: 3, modelSha: TEST_SHA, dim: 8 }
    const earlier = { version: 2, owner: null, legacy: [{ ...jane, centroid: Array.from(embeddingFor(3)) }] }
    writeFileSync(join(dir, 'voiceprints.bin'), testSeal.encrypt(JSON.stringify(earlier)))
    const id = createSpeakerId({
      createExtractor,
      storePath: () => join(dir, 'voiceprints.json'),
      seal: testSeal,
      voiceMemoryOn: () => true,
      modelSha: async () => TEST_SHA
    })
    expect(id.createSession('live:a')).toBe(true)
    expect(id.createSession('import:b')).toBe(true)
    // A voice kept from an earlier version names people in every session, however many are open.
    id.decideLegacyPrint('legacy-1', 'keep')
    for (let i = 0; i < 3; i++) await id.labelSessionWindow('live:a', windowFor(3), 'live')
    await expect(id.labelSessionWindow('import:b', windowFor(3), 'import')).resolves.toMatchObject({
      name: 'Jane Doe',
      source: 'profile'
    })
    expect(createExtractor).toHaveBeenCalledTimes(1)
  })

  it('snapshotting a normal terminal session flushes its qualified operator buffer', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 3; i++) await id.labelSessionMicWindow('live:a', windowFor(4), 'live')
    expect(id.snapshotSession('live:a')).not.toBeNull()

    const fresh = makeId()
    expect(fresh.createSession('live:b')).toBe(true)
    await expect(fresh.labelSessionWindow('live:b', windowFor(4), 'live')).resolves.toMatchObject({ echo: true })
  })
})

/** A voice at `degrees` in the x/z plane, or the y axis for a clearly different person. */
function angled(degrees: number): Float32Array {
  const v = new Float32Array(8)
  v[0] = Math.cos((degrees * Math.PI) / 180)
  v[2] = Math.sin((degrees * Math.PI) / 180)
  return v
}
function otherPerson(): Float32Array {
  const v = new Float32Array(8)
  v[1] = 1
  return v
}

/** Window i of a scripted meeting: the extractor answers with the i-th voice of the script. */
function scriptedId(script: Float32Array[]) {
  return makeId({ compute: async (samples) => script[Math.round(samples[0])] ?? null })
}

/** One voice that drifts: Speaker 1 at 0 degrees, a second person, then the same voice 65 degrees away opens
 *  "Speaker 3", and five windows halfway between keep pulling Speaker 1 toward it. The 8th window triggers the merge. */
const DRIFT_SCRIPT = [angled(0), otherPerson(), angled(65), angled(32), angled(32), angled(32), angled(32), angled(32)]

describe('live label merging (SPK round 2)', () => {
  it('merges a drifting voice into the lower label on the 8th window and tells the renderer', async () => {
    const id = scriptedId([...DRIFT_SCRIPT, angled(65), angled(65)])
    expect(id.createSession('live:100')).toBe(true)
    const labels = []
    for (let i = 0; i < 8; i++) labels.push(await id.labelSessionWindow('live:100', windowFor(i), 'live'))

    expect(labels.map((l) => l?.name)).toEqual([
      'Speaker 1',
      'Speaker 2',
      'Speaker 3',
      'Speaker 1',
      'Speaker 1',
      'Speaker 1',
      'Speaker 1',
      'Speaker 1'
    ])
    expect(labels.slice(0, 7).every((l) => l?.relabel === undefined)).toBe(true)
    expect(labels[7]?.relabel).toEqual({ 'Speaker 3': 'Speaker 1' })

    // The drifting voice is now Speaker 1, and the relabel is not repeated.
    const later = await id.labelSessionWindow('live:100', windowFor(8), 'live')
    expect(later).toMatchObject({ name: 'Speaker 1' })
    expect(later?.relabel).toBeUndefined()
    const other = await id.labelSessionWindow('live:100', windowFor(1), 'live')
    expect(other?.name).toBe('Speaker 2')
  })

  it('does not skip windows that come back without a label when counting toward the merge', async () => {
    // Index 7 is unusable, so the 8th labelled window is the one at index 8.
    const id = scriptedId([...DRIFT_SCRIPT.slice(0, 7), null as unknown as Float32Array, angled(32)])
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 7; i++) await id.labelSessionWindow('live:100', windowFor(i), 'live')
    await expect(id.labelSessionWindow('live:100', windowFor(7), 'live')).resolves.toBeNull()
    const eighth = await id.labelSessionWindow('live:100', windowFor(8), 'live')
    expect(eighth).toMatchObject({ name: 'Speaker 1', relabel: { 'Speaker 3': 'Speaker 1' } })
  })

  it('folds the absorbed embedding buffer into the survivor', async () => {
    const id = scriptedId(DRIFT_SCRIPT)
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 8; i++) await id.labelSessionWindow('live:100', windowFor(i), 'live')

    // Speaker 1 heard windows 0 and 3..7 (six), and the merge brought in the one Speaker 3 heard: seven.
    expect(id.exportSessionPrints('live:100').map((p) => [p.label, p.windows])).toEqual([
      ['Speaker 1', 7],
      ['Speaker 2', 1]
    ])
    const snapshot = id.snapshotSession('live:100')!
    expect(id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: 'Survivor' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('caps the survivor buffer at eight however many windows follow the merge', async () => {
    const id = scriptedId([...DRIFT_SCRIPT, ...Array.from({ length: 12 }, () => angled(32))])
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 20; i++) await id.labelSessionWindow('live:100', windowFor(i), 'live')

    // Speaker 3 no longer exists; the survivor holds a full buffer of eight.
    expect(id.exportSessionPrints('live:100').map((p) => [p.label, p.windows])).toEqual([
      ['Speaker 1', 8],
      ['Speaker 2', 1]
    ])
    const snapshot = id.snapshotSession('live:100')!
    expect(id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: 'Survivor' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('finalizeLiveSessionByKey merges what is left, never renumbers, and reports every merge', async () => {
    const id = scriptedId([angled(0), otherPerson(), angled(65), angled(32)])
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 4; i++) await id.labelSessionWindow('live:100', windowFor(i), 'live')
    // Four windows: no live merge yet. Speaker 1 sits at ~6 degrees from the one 32 degree window, Speaker 3 at 65.
    const mapping = id.finalizeLiveSessionByKey('live:100')
    expect(mapping.get('Speaker 3')).toBe('Speaker 1')
    expect(mapping.has('Speaker 2')).toBe(false)
    expect(mapping.has('Speaker 1')).toBe(false)
    // A later live merge at close reports the same pair again rather than losing it.
    expect(id.finalizeLiveSessionByKey('live:100')).toEqual(mapping)
  })

  it('finalizeLiveSessionByKey on an unknown or invalid key returns an empty map', () => {
    const id = makeId()
    expect(id.finalizeLiveSessionByKey('live:missing')).toEqual(new Map())
    expect(id.finalizeLiveSessionByKey('')).toEqual(new Map())
  })

  it('emits no relabel after the session is discarded', async () => {
    const id = scriptedId(DRIFT_SCRIPT)
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 7; i++) await id.labelSessionWindow('live:100', windowFor(i), 'live')
    id.discardSession()
    await expect(id.labelSessionWindow('live:100', windowFor(7), 'live')).resolves.toBeNull()
    expect(id.finalizeLiveSessionByKey('live:100')).toEqual(new Map())
  })

  it('never merges in an import session or through the unkeyed API', async () => {
    const imported = scriptedId(DRIFT_SCRIPT)
    expect(imported.createSession('import:a')).toBe(true)
    const labels = []
    for (let i = 0; i < 8; i++) labels.push(await imported.labelSessionWindow('import:a', windowFor(i), 'import'))
    expect(labels.every((l) => l?.relabel === undefined)).toBe(true)
    expect(labels[2]?.name).toBe('Speaker 3')

    const legacy = scriptedId(DRIFT_SCRIPT)
    const legacyLabels = []
    for (let i = 0; i < 8; i++) legacyLabels.push(await legacy.labelWindow(windowFor(i), 'live'))
    expect(legacyLabels.every((l) => l?.relabel === undefined)).toBe(true)
  })

  it('marks a forced guess as low confidence when everything else about the window is solid', async () => {
    // Nine distinct voices against the cap of eight: the ninth is pinned to the nearest cluster.
    const voices = Array.from({ length: 8 }, (_, axis) => {
      const v = new Float32Array(12)
      v[axis] = 1
      return v
    })
    const ninth = new Float32Array(12)
    ninth[8] = 0.9
    ninth[0] = 0.1
    const id = makeId({ compute: async (samples) => [...voices, ninth][Math.round(samples[0])] ?? null })
    const twoSeconds = (i: number): Float32Array => Float32Array.from({ length: 32_000 }, (_, n) => (n === 0 ? i : 0))
    expect(id.createSession('live:100')).toBe(true)
    // Eight windows is also the live merge cadence: these voices are orthogonal, so nothing merges.
    const labels = []
    for (let i = 0; i < 8; i++) labels.push(await id.labelSessionWindow('live:100', twoSeconds(i), 'live'))
    expect(labels.map((l) => l?.confidence)).toEqual(Array(8).fill('high'))
    const forced = await id.labelSessionWindow('live:100', twoSeconds(8), 'live')
    expect(forced).toMatchObject({ name: 'Speaker 1', confidence: 'low' })
  })
})

/** Five seconds of the voice on `axis`, long enough that four of them fix the owner after 20 s. */
function micWindow(axis: number): Float32Array {
  return new Float32Array(16_000 * 5).fill(axis)
}

describe('microphone ownership and room voices', () => {
  it('no voiceprint: the dominant mic cluster is the owner and gets no session label', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 4; i++) await expect(id.labelSessionMicWindow('live:a', micWindow(0), 'live')).resolves.toBeNull()
  })

  it('a second same-room voice on the mic gets Speaker N in the loopback numbering, never the owner', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 5; i++) await id.labelSessionMicWindow('live:a', micWindow(0), 'live')
    const room = await id.labelSessionMicWindow('live:a', micWindow(1), 'live')
    expect(room).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(room?.echo).toBeUndefined()
    await expect(id.labelSessionMicWindow('live:a', micWindow(1), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    // The next voice heard on the loopback takes the next number, not a repeat.
    await expect(id.labelSessionWindow('live:a', windowFor(2), 'live')).resolves.toMatchObject({ name: 'Speaker 2' })
  })

  it('first mic speaker with less total speech is relabelled Speaker N once the owner is fixed', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    await expect(id.labelSessionMicWindow('live:a', micWindow(0), 'live')).resolves.toBeNull()
    await expect(id.labelSessionMicWindow('live:a', micWindow(1), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    await expect(id.labelSessionMicWindow('live:a', micWindow(1), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    const fixed = await id.labelSessionMicWindow('live:a', micWindow(1), 'live')
    expect(fixed).toMatchObject({ ownerChange: { toOwner: 'Speaker 1', former: 'Speaker 2' } })
    await expect(id.labelSessionMicWindow('live:a', micWindow(0), 'live')).resolves.toMatchObject({ name: 'Speaker 2' })
  })

  it('same-room-3 with an owner print labels the owner from the print, not dominance', async () => {
    const id = makeId()
    expect(id.createSession('live:1')).toBe(true)
    for (let i = 0; i < 3; i++) await id.labelSessionMicWindow('live:1', micWindow(0), 'live')
    expect(id.snapshotSession('live:1')).not.toBeNull()
    expect(id.ownerVoiceStatus()).toBe('learned')

    expect(id.createSession('live:2')).toBe(true)
    await id.labelSessionMicWindow('live:2', micWindow(1), 'live')
    await expect(id.labelSessionMicWindow('live:2', micWindow(0), 'live')).resolves.toMatchObject({
      ownerChange: { toOwner: null, former: 'Speaker 1' }
    })
    for (let i = 0; i < 6; i++) {
      await expect(id.labelSessionMicWindow('live:2', micWindow(1), 'live')).resolves.toMatchObject({
        name: 'Speaker 1'
      })
    }
    await expect(id.labelSessionMicWindow('live:2', micWindow(0), 'live')).resolves.toBeNull()
  })

  it('mic window matching an active system cluster is bleed and creates no room voice', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 5; i++) await id.labelSessionMicWindow('live:a', micWindow(0), 'live')
    await expect(id.labelSessionWindow('live:a', windowFor(3), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    await expect(id.labelSessionMicWindow('live:a', micWindow(3), 'live')).resolves.toBeNull()
    await expect(id.labelSessionWindow('live:a', windowFor(4), 'live')).resolves.toMatchObject({ name: 'Speaker 2' })
  })

  it('a room voice can be renamed and keeps its name on the mic', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 5; i++) await id.labelSessionMicWindow('live:a', micWindow(0), 'live')
    await id.labelSessionMicWindow('live:a', micWindow(1), 'live')
    expect(id.renameSessionSpeaker('live:a', 'Speaker 1', 'Jane Doe', false)).toMatchObject({ ok: true })
    await expect(id.labelSessionMicWindow('live:a', micWindow(1), 'live')).resolves.toMatchObject({ name: 'Jane Doe' })
  })

  it('This is me confirms the owner cluster so a consented print is written at close', async () => {
    const run = async (key: string, thisIsMe: boolean) => {
      const id = makeId()
      expect(id.createSession(key)).toBe(true)
      for (let i = 0; i < 4; i++) await id.labelSessionMicWindow(key, micWindow(0), 'live')
      for (let i = 0; i < 3; i++) await id.labelSessionMicWindow(key, micWindow(1), 'live')
      if (thisIsMe) {
        expect(id.markSessionOwner(key, 'Speaker 1')).toEqual({
          ok: true,
          change: { toOwner: 'Speaker 1', former: 'Speaker 2' }
        })
      }
      expect(id.snapshotSession(key)).not.toBeNull()
      return id.ownerVoiceStatus()
    }
    // Same voiceprint store for both runs, so the control comes first.
    expect(await run('live:other', false)).toBe('none')
    expect(await run('live:own', true)).toBe('learned')
  })

  it('This is me finds a renamed room voice by the name the lines show', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 5; i++) await id.labelSessionMicWindow('live:a', micWindow(0), 'live')
    await id.labelSessionMicWindow('live:a', micWindow(1), 'live')
    id.renameSessionSpeaker('live:a', 'Speaker 1', 'Jane Doe', false)
    expect(id.markSessionOwner('live:a', 'Jane Doe')).toEqual({
      ok: true,
      change: { toOwner: 'Jane Doe', former: 'Speaker 2' }
    })
    expect(id.markSessionOwner('live:a', 'Nobody')).toEqual({ ok: false, reason: 'unknown-speaker' })
    expect(id.markSessionOwner('live:missing', 'Speaker 1')).toEqual({ ok: false, reason: 'unknown-speaker' })
  })

  it('Not me turns the owner line into Speaker N', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 5; i++) await id.labelSessionMicWindow('live:a', micWindow(0), 'live')
    await id.labelSessionMicWindow('live:a', micWindow(1), 'live')
    expect(id.markSessionNotOwner('live:a')).toEqual({
      ok: true,
      change: { toOwner: 'Speaker 1', former: 'Speaker 2' }
    })
    await expect(id.labelSessionMicWindow('live:a', micWindow(0), 'live')).resolves.toMatchObject({ name: 'Speaker 2' })
    expect(id.markSessionNotOwner('live:missing')).toEqual({ ok: false, reason: 'unknown-speaker' })
  })
})
