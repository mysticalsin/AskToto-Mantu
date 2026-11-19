import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createSpeakerId } from './speaker-id'

function embeddingFor(axis: number): Float32Array {
  const embedding = new Float32Array(8)
  embedding[axis] = 1
  embedding[7] = 0.1
  return embedding
}
const windowFor = (axis: number): Float32Array => Float32Array.from([axis])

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

let dir: string
const encrypt = vi.fn((text: string) => Buffer.from(text, 'utf8'))
const seal = { encrypt, decrypt: (buf: Buffer) => buf.toString('utf8') }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-id-rename-'))
  encrypt.mockClear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function makeId(
  options: {
    save?: boolean
    locked?: boolean
    dir?: string
    compute?: (samples: Float32Array) => Promise<Float32Array | null>
  } = {}
) {
  return createSpeakerId({
    createExtractor: () => ({
      compute: options.compute ?? (async (samples) => (samples.length ? embeddingFor(Math.round(samples[0])) : null))
    }),
    storePath: () => join(options.dir ?? dir, 'voiceprints.json'),
    seal,
    canSaveVoiceprints: () => options.save ?? true,
    explicitSaveBlocked: () => options.locked ?? false
  })
}

async function windows(id: ReturnType<typeof makeId>, key: string, axes: number[]) {
  const labels = []
  for (const axis of axes) labels.push(await id.labelSessionWindow(key, windowFor(axis), 'live'))
  return labels
}

describe('renaming a speaker of a live meeting', () => {
  it('returns the new name for the next window of that voice and leaves the other voice alone', async () => {
    const id = makeId()
    expect(id.createSession('live:1')).toBe(true)
    await windows(id, 'live:1', [0, 1])

    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', false)).toEqual({ ok: true, remembered: false })
    const [again, other] = await windows(id, 'live:1', [0, 1])
    expect(again).toMatchObject({ name: 'Jane Doe', source: 'cluster' })
    expect(other).toMatchObject({ name: 'Speaker 2' })
  })

  it('renames again from the name it was given', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', false)
    expect(id.renameSessionSpeaker('live:1', 'Jane Doe', 'Janet Doe', false).ok).toBe(true)
    await expect(id.labelSessionWindow('live:1', windowFor(0), 'live')).resolves.toMatchObject({ name: 'Janet Doe' })
  })

  it('refuses an unknown label, an unknown meeting and a name that is not a person', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 9', 'Jane Doe', false)).toMatchObject({
      ok: false,
      reason: 'unknown-speaker'
    })
    expect(id.renameSessionSpeaker('live:404', 'Speaker 1', 'Jane Doe', false)).toMatchObject({
      ok: false,
      reason: 'unknown-speaker'
    })
    for (const bad of ['Speaker 4', '__operator__', 'You', '']) {
      expect(id.renameSessionSpeaker('live:1', 'Speaker 1', bad, false)).toMatchObject({
        ok: false,
        reason: 'invalid-name'
      })
    }
    await expect(id.labelSessionWindow('live:1', windowFor(0), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
  })
})

describe('remembering a renamed voice', () => {
  it('without the rename tick writes nothing while saving voiceprints is off', async () => {
    const id = makeId({ save: false })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0, 0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', false)).toEqual({ ok: true, remembered: false })
    id.snapshotSession('live:1')
    expect(encrypt).not.toHaveBeenCalled()
    expect(id.listProfiles()).toEqual([])
  })

  it('remembers exactly the one voice the user ticked even while saving voiceprints is off', async () => {
    const id = makeId({ save: false })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0, 1, 1])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({ ok: true, remembered: true })
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }]) // the other voice is not saved
  })

  it('a voice ticked with one window is still remembered at close while saving voiceprints is off', async () => {
    const id = makeId({ save: false })
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    await windows(id, 'live:1', [0])
    expect(id.snapshotSession('live:1')).not.toBeNull()
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }])
  })

  it('a remembered voice does not switch automatic enrolment on: other names are still not saved', async () => {
    const id = makeId({ save: false })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0, 1, 1, 1])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    const snapshot = id.snapshotSession('live:1')
    expect(snapshot).not.toBeNull()
    if (snapshot) expect(id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 2', name: 'Alex Test' }])).toBe(0)
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }])
  })

  it('a managed lock on saving wins over the tick: nothing is saved or queued, the answer is saving-off', async () => {
    const id = makeId({ save: false, locked: true })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({
      ok: true,
      remembered: false,
      reason: 'saving-off'
    })
    await windows(id, 'live:1', [0])
    expect(id.snapshotSession('live:1')).not.toBeNull()
    expect(encrypt).not.toHaveBeenCalled()
    expect(id.listProfiles()).toEqual([])
  })

  it('a managed lock that is not blocking saving does not stop the tick', async () => {
    const id = makeId({ save: true, locked: false })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({ ok: true, remembered: true })
  })

  it('enrols at once when at least two windows back the voice', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({ ok: true, remembered: true })
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }])
  })

  it('with one window says more speech is needed, and enrols at close once a second window arrived', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({
      ok: true,
      remembered: false,
      reason: 'need-more-speech'
    })
    expect(id.listProfiles()).toEqual([])

    await windows(id, 'live:1', [0])
    expect(id.snapshotSession('live:1')).not.toBeNull()
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }])
  })

  it('never enrols a voice with fewer than two windows, not even at close', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    id.snapshotSession('live:1')
    expect(id.listProfiles()).toEqual([])
    expect(encrypt).not.toHaveBeenCalled()
  })

  it('labels the voice by name, as a saved profile, in a later meeting', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)

    expect(id.createSession('live:2')).toBe(true)
    const [again, other] = await windows(id, 'live:2', [0, 1])
    expect(again).toMatchObject({ name: 'Jane Doe', source: 'profile' })
    expect(other).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
  })

  it('discarding the session clears the names and queued voices, so nothing is written later', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    id.discardSession()

    expect(id.snapshotSession('live:1')).toBeNull()
    expect(id.createSession('live:1')).toBe(true)
    await expect(id.labelSessionWindow('live:1', windowFor(0), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
    expect(id.snapshotSession('live:1')).not.toBeNull()
    expect(encrypt).not.toHaveBeenCalled()
    expect(id.listProfiles()).toEqual([])
  })

  it('does not merge a voice that already belongs to a different saved name', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0])
    await id.enroll('Alex Test', [windowFor(0), windowFor(0)])

    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({ ok: true, remembered: false })
    expect(id.listProfiles()).toEqual([{ name: 'Alex Test', samples: 2 }])
  })
})

describe('prints of a live meeting', () => {
  it('exports copies of the buffers under the names the transcript carries', async () => {
    const id = makeId()
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 0, 1])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', false)

    const prints = id.exportSessionPrints('live:1')
    expect(prints.map((p) => [p.label, p.windows])).toEqual([
      ['Jane Doe', 2],
      ['Speaker 2', 1]
    ])
    expect(prints[0].embeddings).toHaveLength(2)
    expect(prints[0].embeddings[0].length).toBe(8)
    prints[0].embeddings[0].fill(9)
    expect(id.exportSessionPrints('live:1')[0].embeddings[0][0]).toBe(1)
    expect(id.exportSessionPrints('live:404')).toEqual([])
  })

  it('enrols from kept prints only with at least two embeddings and the opt-in', () => {
    const id = makeId()
    const two = [embeddingFor(3), embeddingFor(3)]
    expect(id.enrollFromPrints('Jane Doe', [embeddingFor(3)])).toBe(false)
    expect(id.enrollFromPrints('Jane Doe', two)).toBe(true)
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 2 }])

    const off = makeId({ save: false, dir: mkdtempSync(join(tmpdir(), 'speaker-id-rename-off-')) })
    expect(off.enrollFromPrints('Jane Doe', two)).toBe(false)
    expect(off.listProfiles()).toEqual([])
  })

  it('refuses prints that already belong to a different saved name', async () => {
    const id = makeId()
    await id.enroll('Alex Test', [windowFor(3), windowFor(3)])
    expect(id.enrollFromPrints('Jane Doe', [embeddingFor(3), embeddingFor(3)])).toBe(false)
    expect(id.listProfiles()).toEqual([{ name: 'Alex Test', samples: 2 }])
  })
})

describe('a name given to a voice that later merges', () => {
  const SCRIPT = [angled(0), otherPerson(), angled(65), angled(32), angled(32), angled(32), angled(32), angled(32)]

  it('moves to the surviving label and tells the renderer which lines to move', async () => {
    const id = makeId({ compute: async (samples) => SCRIPT[Math.round(samples[0])] ?? null })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 1, 2])
    expect(id.renameSessionSpeaker('live:1', 'Speaker 3', 'Jane Doe', false).ok).toBe(true)

    const rest = await windows(id, 'live:1', [3, 4, 5, 6, 7])
    expect(rest[4]).toMatchObject({ name: 'Jane Doe', relabel: { 'Speaker 3': 'Jane Doe', 'Speaker 1': 'Jane Doe' } })
    expect(rest[3]?.name).toBe('Speaker 1') // before the merge the surviving label is still unnamed
  })

  it('finalize reports the survivor under the name it carries', async () => {
    const id = makeId({ compute: async (samples) => SCRIPT[Math.round(samples[0])] ?? null })
    id.createSession('live:1')
    await windows(id, 'live:1', [0, 1, 2, 3, 4, 5, 6, 7])
    id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', false)
    expect(id.finalizeLiveSessionByKey('live:1')).toEqual(new Map([['Speaker 3', 'Jane Doe']]))
  })
})
