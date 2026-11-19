/**
 * The voiceprint policy (docs/design/SPEAKER-ID-DESIGN.md, ISSUES 12:03 and 12:06): only the owner's own print is ever
 * learned, with consent, from a confirmed owner voice, stamped with the voice model. Nobody else is saved, whatever
 * the settings or the old Remember tick say. Voices kept from earlier versions are dormant until Kept and Voice memory.
 *
 * Tests that would pass on a build that still saved voices on the old opt-in run with that opt-in on (`oldOptIn`), so
 * such a build saves something and the test fails.
 */
import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectiveSpeakerPolicy, SpeakerIdSettingsSchema } from '@shared/speaker-settings'
import type { Settings } from '@shared/ipc'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createSpeakerBackfill } from './speaker-backfill'
import { createSpeakerId, type SpeakerId, type SpeakerIdDeps } from './speaker-id'
import { PINNED_EMBEDDING_SHA256 } from './speaker-model-stamp'
import { createVoiceprintStore } from './speaker-voiceprint-store'

const SHA = '9'.repeat(64)
const OTHER_SHA = '8'.repeat(64)
const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => Buffer.from(buf.toString('utf8').slice(6), 'base64').reverse().toString('utf8')
}

/** The vector the fake extractor gives a window on `axis`: voices are chosen by constructing windows. */
const voiceOf = (axis: number): number[] => {
  const v = new Array<number>(8).fill(0)
  v[axis] = 1
  v[7] = 0.1
  return v
}
const windowFor = (axis: number): Float32Array => Float32Array.from([axis, 0.5, 0.5])
const extractor = {
  compute: async (samples: Float32Array): Promise<Float32Array | null> =>
    samples.length === 0 ? null : Float32Array.from(voiceOf(Math.round(samples[0])))
}

/** The settings of the build before this policy: saving on a tick or a global switch. Passed on purpose, so a build
 *  that still honoured them would save a voice; this one ignores them. */
const OLD_OPT_IN = { canSaveVoiceprints: () => true, explicitSaveBlocked: () => false } as unknown as SpeakerIdDeps

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-policy-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const binPath = (): string => join(dir, 'voiceprints.bin')

interface Mode {
  consent?: boolean
  memory?: boolean
  oldOptIn?: boolean
  modelSha?: string | null
}
function makeId(mode: Mode = {}): SpeakerId {
  return createSpeakerId({
    createExtractor: () => extractor,
    storePath: () => join(dir, 'voiceprints.json'),
    seal: testSeal,
    ownerVoiceConsented: () => mode.consent ?? false,
    voiceMemoryOn: () => mode.memory ?? false,
    modelSha: async () => (mode.modelSha === undefined ? SHA : mode.modelSha),
    ...(mode.oldOptIn ? OLD_OPT_IN : {})
  })
}

/** Let the construction-time model stamp and any store move settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** One meeting: the mic windows, then the THEM windows, in the order given. Returns the THEM labels. */
async function hold(id: SpeakerId, key: string, voices: { mic?: number[]; them?: number[] }) {
  expect(id.createSession(key)).toBe(true)
  for (const axis of voices.mic ?? []) await id.observeSessionOperatorWindow(key, windowFor(axis), 'live')
  const labels = []
  for (const axis of voices.them ?? []) labels.push(await id.labelSessionWindow(key, windowFor(axis), 'live'))
  return labels
}

/** The sealed store as it is on disk, or null when there is none. */
function onDisk(): {
  version: number
  owner: { centroid: number[]; samples: number } | null
  legacy: unknown[]
} | null {
  return existsSync(binPath()) ? JSON.parse(testSeal.decrypt(readFileSync(binPath()))) : null
}

const readOwner = () =>
  createVoiceprintStore({
    path: () => join(dir, 'voiceprints.json'),
    seal: testSeal,
    modelSha: async () => SHA,
    audit: vi.fn()
  }).load().owner

/** A sealed store of the earlier version: a list of named profiles. */
function seedEarlier(profiles: Array<{ name: string; axis: number; samples?: number }>): void {
  const list = profiles.map((p) => ({ name: p.name, centroid: voiceOf(p.axis), samples: p.samples ?? 4 }))
  writeFileSync(binPath(), testSeal.encrypt(JSON.stringify({ version: 1, profiles: list })))
}

function seedOwner(axis: number, modelSha: string): void {
  const owner = { centroid: voiceOf(axis), samples: 3, modelSha, dim: 8 }
  writeFileSync(binPath(), testSeal.encrypt(JSON.stringify({ version: 2, owner, legacy: [] })))
}

describe('the owner print', () => {
  it('owner print is recognised across two separate meetings when consent is granted', async () => {
    const first = makeId({ consent: true })
    await hold(first, 'live:1', { mic: [4, 4, 4] })
    first.snapshotSession('live:1')

    const second = makeId({ consent: true })
    await hold(second, 'live:2', {})
    await expect(second.labelSessionWindow('live:2', windowFor(4), 'live')).resolves.toMatchObject({
      echo: true,
      isOwner: true
    })
    expect(second.ownerVoiceStatus()).toBe('learned')
  })

  it('no consent: closing a meeting writes no owner print', async () => {
    const id = makeId({ oldOptIn: true })
    await hold(id, 'live:1', { mic: [4, 4, 4, 4] })
    id.snapshotSession('live:1')
    await flush()
    expect(existsSync(binPath())).toBe(false)
    expect(readOwner()).toBeNull()
  })

  it('a revoked or absent consent at close writes nothing even with a clear owner voice', async () => {
    const id = makeId({ consent: false })
    await hold(id, 'live:1', { mic: [4, 4, 4, 4, 4] })
    id.snapshotSession('live:1')
    id.resetSession()
    expect(readdirSync(dir)).toEqual([])
  })

  it('two voices on the mic and no This is me: consent granted, no owner print written', async () => {
    const id = makeId({ consent: true, oldOptIn: true })
    await hold(id, 'live:1', { mic: [4, 4, 4, 6, 6] })
    id.snapshotSession('live:1')
    await flush()
    expect(existsSync(binPath())).toBe(false)
  })

  it('one mic voice with 90 percent or more of the mic speech is the owner, learned from its windows only', async () => {
    const id = makeId({ consent: true })
    await hold(id, 'live:1', { mic: [...Array.from({ length: 18 }, () => 4), 6] })
    id.snapshotSession('live:1')
    const owner = onDisk()?.owner
    expect(owner?.samples).toBe(8) // the cluster buffer keeps the eight most recent windows
    expect(owner?.centroid[4]).toBeGreaterThan(0.99)
    expect(owner?.centroid[6]).toBe(0)
  })

  it('too few windows is not enough evidence to learn the owner', async () => {
    const id = makeId({ consent: true })
    await hold(id, 'live:1', { mic: [4, 4] })
    id.snapshotSession('live:1')
    expect(existsSync(binPath())).toBe(false)
  })

  it('renaming another voice to the owner name does not change the owner print', async () => {
    const first = makeId({ consent: true })
    await hold(first, 'live:1', { mic: [4, 4, 4] })
    first.snapshotSession('live:1')
    const before = onDisk()
    expect(before).not.toBeNull()
    expect(before?.owner).toBeTruthy()

    const second = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(second, 'live:2', { them: [2, 2, 2] })
    expect(second.renameSessionSpeaker('live:2', 'Speaker 1', 'Tony', true).remembered).toBe(false)
    second.snapshotSession('live:2')
    await flush()
    expect(onDisk()).toEqual(before)
    expect(second.ownerVoiceStatus()).toBe('learned')
  })

  it('a later meeting reinforces the print from the same voice and ignores a different voice on the mic', async () => {
    const first = makeId({ consent: true })
    await hold(first, 'live:1', { mic: [4, 4, 4] })
    first.snapshotSession('live:1')

    const same = makeId({ consent: true })
    await hold(same, 'live:2', { mic: [4, 4, 4] })
    same.snapshotSession('live:2')
    expect(onDisk()?.owner?.samples).toBe(6)

    const guest = makeId({ consent: true })
    await hold(guest, 'live:3', { mic: [6, 6, 6] })
    guest.snapshotSession('live:3')
    expect(onDisk()?.owner?.samples).toBe(6)
    expect(onDisk()?.owner?.centroid[6]).toBe(0)
  })

  it('delete owner voice, next meeting has no owner match', async () => {
    const first = makeId({ consent: true })
    await hold(first, 'live:1', { mic: [4, 4, 4] })
    first.snapshotSession('live:1')
    expect(first.deleteOwnerVoice()).toBe(true)
    expect(first.deleteOwnerVoice()).toBe(false)

    const second = makeId({ consent: true })
    await hold(second, 'live:2', {})
    const label = await second.labelSessionWindow('live:2', windowFor(4), 'live')
    expect(label?.echo).toBeFalsy()
    expect(label).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(second.ownerVoiceStatus()).toBe('none')
  })

  it('a print stamped with another model sha is not used and status is model-changed', async () => {
    seedOwner(4, OTHER_SHA)
    const id = makeId({ consent: true })
    await flush()
    expect(id.ownerVoiceStatus()).toBe('model-changed')
    await hold(id, 'live:1', {})
    const label = await id.labelSessionWindow('live:1', windowFor(4), 'live')
    expect(label?.echo).toBeFalsy()
  })

  it('a print is not used while the installed model has no stamp', async () => {
    seedOwner(4, SHA)
    const id = makeId({ consent: true, modelSha: null })
    await flush()
    expect(id.ownerVoiceStatus()).toBe('model-changed')
  })

  it('an owner print is not used once consent is withdrawn', async () => {
    seedOwner(4, SHA)
    const id = makeId({ consent: false })
    await hold(id, 'live:1', {})
    const label = await id.labelSessionWindow('live:1', windowFor(4), 'live')
    expect(label?.echo).toBeFalsy()
  })
})

describe('pinned model', () => {
  it('pinned sha constant matches fetch-speaker-model.mjs', () => {
    const script = readFileSync(join(__dirname, '..', '..', 'scripts', 'fetch-speaker-model.mjs'), 'utf8')
    const pinned = /const EMBEDDING = \{[^}]*sha256: '([0-9a-f]{64})'/.exec(script)?.[1]
    expect(pinned).toBeDefined()
    expect(PINNED_EMBEDDING_SHA256).toBe(pinned)
  })
})

describe('voices from earlier versions', () => {
  it('v1 store migrates every profile to pending legacy, operator labelled, atomic rewrite', async () => {
    seedEarlier([
      { name: 'Jane Doe', axis: 2 },
      { name: '__operator__', axis: 4, samples: 9 }
    ])
    const id = makeId()
    await flush()
    expect(id.listLegacyPrints()).toEqual([
      { id: 'legacy-1', label: 'Jane Doe', decision: 'pending', usable: true },
      { id: 'legacy-operator', label: 'Your own voice (earlier version)', decision: 'pending', usable: true }
    ])
    expect(onDisk()?.version).toBe(2)
    expect(readdirSync(dir)).toEqual(['voiceprints.bin'])
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 4 }])
  })

  it('dormant: kept legacy print with voice memory off yields Speaker N', async () => {
    seedEarlier([{ name: 'Jane Doe', axis: 2 }])
    const id = makeId({ memory: false })
    await flush()
    expect(id.decideLegacyPrint('legacy-1', 'keep')).toBe(true)
    await hold(id, 'live:1', {})
    await expect(id.labelSessionWindow('live:1', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1',
      source: 'cluster'
    })
  })

  it('reactivated: kept legacy print with voice memory on names the voice', async () => {
    seedEarlier([{ name: 'Jane Doe', axis: 2 }])
    const id = makeId({ memory: true })
    await flush()
    expect(id.decideLegacyPrint('legacy-1', 'keep')).toBe(true)
    await hold(id, 'live:1', {})
    await expect(id.labelSessionWindow('live:1', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Jane Doe',
      source: 'profile'
    })
  })

  it('pending legacy print is never used even with voice memory on', async () => {
    seedEarlier([{ name: 'Jane Doe', axis: 2 }])
    const id = makeId({ memory: true })
    await flush()
    await hold(id, 'live:1', {})
    await expect(id.labelSessionWindow('live:1', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1',
      source: 'cluster'
    })
  })

  it('a kept print made by another model is listed as unusable and never names anyone', async () => {
    seedEarlier([{ name: 'Jane Doe', axis: 2 }])
    const later = makeId({ memory: true })
    await flush() // the earlier list is moved and stamped with the installed model
    expect(later.listLegacyPrints()[0]).toMatchObject({ id: 'legacy-1', usable: true })
    // The installed model then changes: the stored print no longer matches it.
    const changed = makeId({ memory: true, modelSha: OTHER_SHA })
    await flush()
    expect(changed.listLegacyPrints()[0]).toMatchObject({ id: 'legacy-1', usable: false })
    changed.decideLegacyPrint('legacy-1', 'keep')
    await hold(changed, 'live:1', {})
    await expect(changed.labelSessionWindow('live:1', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1'
    })
  })

  it('deleting a legacy voice removes it for good', async () => {
    seedEarlier([{ name: 'Jane Doe', axis: 2 }])
    const id = makeId({ memory: true })
    await flush()
    expect(id.decideLegacyPrint('legacy-1', 'delete')).toBe(true)
    expect(id.listLegacyPrints()).toEqual([])
    expect(id.decideLegacyPrint('legacy-1', 'delete')).toBe(false)
  })
})

describe('nobody else is ever saved', () => {
  it('voice memory on never enrols new people', async () => {
    const first = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(first, 'live:1', { them: [2, 2, 2, 2] })
    first.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    first.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])
    const snapshot = first.snapshotSession('live:1')
    expect(first.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])).toBe(0)
    expect(await first.enroll('Jane Doe', [windowFor(2), windowFor(2)])).toBe(false)
    const prints = [Float32Array.from(voiceOf(2)), Float32Array.from(voiceOf(2))]
    expect(first.enrollFromPrints('Jane Doe', prints)).toBe(false)

    const second = makeId({ consent: true, memory: true, oldOptIn: true })
    await flush()
    expect(second.listProfiles()).toEqual([])
    await hold(second, 'live:2', {})
    await expect(second.labelSessionWindow('live:2', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1',
      source: 'cluster'
    })
  })

  it('a non-owner voice from meeting 1 is not recognised in meeting 2', async () => {
    const first = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(first, 'live:1', { them: [2, 2, 2, 2] })
    first.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)
    const snapshot = first.snapshotSession('live:1')
    first.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])

    const second = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(second, 'live:2', {})
    await expect(second.labelSessionWindow('live:2', windowFor(2), 'live')).resolves.toMatchObject({
      name: 'Speaker 1',
      source: 'cluster'
    })
  })

  it('rename with remember never enrols another person', async () => {
    const id = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(id, 'live:1', { them: [2, 2, 2] })
    expect(id.renameSessionSpeaker('live:1', 'Speaker 1', 'Jane Doe', true)).toEqual({
      ok: true,
      remembered: false,
      reason: 'others-not-remembered'
    })
    expect(id.renameSessionSpeaker('live:1', 'Jane Doe', 'Jane D', false)).toEqual({ ok: true, remembered: false })
    id.snapshotSession('live:1')
    await flush()
    expect(existsSync(binPath())).toBe(false)
  })

  it('transcript backfill names lines but enrols nothing', async () => {
    const id = makeId({ consent: true, memory: true, oldOptIn: true })
    await hold(id, 'live:1', { them: [2, 2, 2, 2] })
    const snapshot = id.snapshotSession('live:1')!
    const text = "Let's lock the Q3 roadmap today"
    const t0 = 1_700_000_000_000
    const saved = [{ speaker: 'them' as const, text, t: t0 + 10_000, name: 'Speaker 1' }]
    const backfill = createSpeakerBackfill({
      requireAuth: () => true,
      getSettings: () => ({}) as Settings,
      safeMeetingBasename: (file) => file,
      recallRead: async () => ({ ok: true, lines: saved, startedAt: t0 }),
      fetchTeamsTranscript: async () => ({ entries: [{ name: 'Alice Johnson', text, tSec: t0 / 1000 + 10 }] }),
      operatorName: () => 'Operator',
      updateTranscript: async (_settings, _file, transform) => (transform(saved), { ok: true }),
      meetingPath: (_settings, file) => `/meetings/${file}`,
      enqueueIngest: async () => undefined,
      speakerEnabled: () => true,
      speakerId: () => id,
      existingSpeakerId: () => id,
      audit: vi.fn(),
      warn: vi.fn(),
      logFailure: vi.fn()
    })

    await expect(backfill('meeting.md', snapshot)).resolves.toEqual({ ok: true, named: 1 })
    expect(id.listProfiles()).toEqual([])
    expect(existsSync(binPath())).toBe(false)
    await hold(id, 'live:2', {})
    await expect(id.labelSessionWindow('live:2', windowFor(2), 'live')).resolves.toMatchObject({ name: 'Speaker 1' })
  })
})

describe('managed policy', () => {
  const granted = SpeakerIdSettingsSchema.parse({
    voiceMemory: true,
    ownerVoice: { consent: 'granted', at: 1_700_000_000_000, textVersion: '2026-11-19.1' }
  })

  it('managed policy with consent granted is read as none', async () => {
    const managed = effectiveSpeakerPolicy(granted, true)
    expect(managed).toEqual({ ownerVoiceConsented: false, voiceMemory: false })

    // End to end: a meeting under that reading learns no owner print; the same settings unmanaged learn one.
    const locked = makeId({ consent: managed.ownerVoiceConsented })
    await hold(locked, 'live:1', { mic: [4, 4, 4] })
    locked.snapshotSession('live:1')
    expect(existsSync(binPath())).toBe(false)

    const own = effectiveSpeakerPolicy(granted, false)
    const free = makeId({ consent: own.ownerVoiceConsented })
    await hold(free, 'live:2', { mic: [4, 4, 4] })
    free.snapshotSession('live:2')
    expect(existsSync(binPath())).toBe(true)
  })
})
