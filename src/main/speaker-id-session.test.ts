import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createSpeakerId, type SpeakerEnrollmentSnapshot } from './speaker-id'
import { noteScreenScores, resetScreenSpeakers } from './features/speaker-from-screen'
import {
  attributeWindowSpeaker,
  keyedRosterSession,
  resetTeamsRosterSession,
  replaceRosterCandidates
} from './features/speaker-attribution/roster-bindings'
import {
  clearActiveMeetingState,
  setActiveMeetingContext
} from './features/speaker-attribution/active-meeting-state'
import { noteCallWindowTitles, pinRecordingInvite } from './recording-invite'
import { noteRecording } from './features/live-coach/recording-session'

function embeddingFor(axis: number): Float32Array {
  const embedding = new Float32Array(8)
  embedding[axis] = 1
  embedding[7] = 0.1
  return embedding
}

function windowFor(axis: number): Float32Array {
  return Float32Array.from([axis])
}

let dir: string
beforeEach(() => {
  resetScreenSpeakers()
  resetTeamsRosterSession()
  clearActiveMeetingState()
  dir = mkdtempSync(join(tmpdir(), 'speaker-id-session-'))
})
afterEach(() => {
  resetScreenSpeakers()
  resetTeamsRosterSession()
  clearActiveMeetingState()
  rmSync(dir, { recursive: true, force: true })
})

/** An identifier whose user has opted in to saving voiceprints: the behaviour the suites below pin. */
function makeId(
  options: { now?: () => number; compute?: (samples: Float32Array) => Promise<Float32Array | null> } = {}
) {
  return createSpeakerId({
    createExtractor: () => ({
      compute: options.compute ?? (async (samples) => (samples.length ? embeddingFor(Math.round(samples[0])) : null))
    }),
    storePath: () => join(dir, 'voiceprints.json'),
    canSaveVoiceprints: () => true,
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
    expect(id.pendingEnrollmentSnapshots()).toBe(1)
    expect(
      id.enrollFromSnapshot(snapshot, [
        { clusterLabel: 'Speaker 1', name: 'Alice' },
        { clusterLabel: 'Speaker 2', name: '__operator__' }
      ])
    ).toBe(0)
    expect(id.pendingEnrollmentSnapshots()).toBe(0)
    expect(id.listProfiles()).toEqual([])
    expect(id.createSession('live:check')).toBe(true)
    const check = await id.labelSessionWindow('live:check', windowFor(1), 'live')
    expect(check).toMatchObject({ source: 'cluster' })
    expect(check?.echo).toBeFalsy()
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
    const staleOperator = id.observeSessionOperatorWindow('live:100', windowFor(0), 'live')
    await Promise.resolve()

    expect(id.createSession('live:100')).toBe(true)
    for (const resolve of pending) resolve(embeddingFor(0))

    await expect(staleLabel).resolves.toBeNull()
    await expect(staleOperator).resolves.toBeUndefined()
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
    expect(id.pendingEnrollmentSnapshots()).toBe(1)
    expect(
      id.enrollFromSnapshot(snapshot, [
        { clusterLabel: 'Speaker 1', name: '__operator__' },
        { clusterLabel: 'Speaker 2', name: '__operator__' }
      ])
    ).toBe(0)
    expect(id.pendingEnrollmentSnapshots()).toBe(0)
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

  it('moves buffered vectors into a one-shot identity token for delayed enrollment', async () => {
    const id = makeId()
    expect(id.createSession('live:100')).toBe(true)
    for (let i = 0; i < 3; i++) {
      await id.labelSessionWindow('live:100', windowFor(2), 'live')
    }

    const snapshot = id.snapshotSession('live:100')
    expect(snapshot).not.toBeNull()
    await expect(id.labelSessionWindow('live:100', windowFor(2), 'live')).resolves.toBeNull()
    expect(id.pendingEnrollmentSnapshots()).toBe(1)
    expect(id.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: '__operator__' }])).toBe(0)
    expect(id.pendingEnrollmentSnapshots()).toBe(0)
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

    expect(id.pendingEnrollmentSnapshots()).toBe(4)
    expect(id.enrollFromSnapshot(snapshots[0], [{ clusterLabel: 'Speaker 1', name: '__operator__' }])).toBe(0)
    expect(id.pendingEnrollmentSnapshots()).toBe(4)
    expect(id.enrollFromSnapshot(snapshots[1], [{ clusterLabel: 'Speaker 1', name: '__operator__' }])).toBe(0)
    expect(id.pendingEnrollmentSnapshots()).toBe(3)

    time += 30 * 60_000 + 1
    expect(id.pendingEnrollmentSnapshots()).toBe(0)
    expect(id.enrollFromSnapshot(snapshots[4], [{ clusterLabel: 'Speaker 1', name: '__operator__' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])
    expect(id.createSession('live:check')).toBe(true)
    const check = await id.labelSessionWindow('live:check', windowFor(1), 'live')
    expect(check).toMatchObject({ source: 'cluster' })
    expect(check?.echo).toBeFalsy()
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

  it('shares one extractor and profile repository across isolated sessions', async () => {
    const createExtractor = vi.fn(() => ({
      compute: async (samples: Float32Array) => embeddingFor(Math.round(samples[0]))
    }))
    const id = createSpeakerId({
      createExtractor,
      storePath: () => join(dir, 'voiceprints.json'),
      canSaveVoiceprints: () => true
    })
    expect(id.createSession('live:a')).toBe(true)
    expect(id.createSession('import:b')).toBe(true)
    for (let i = 0; i < 3; i++) await id.labelSessionWindow('live:a', windowFor(3), 'live')
    const snapshot = id.snapshotSession('live:a')!
    expect(id.enrollFromSnapshot(snapshot, [{ clusterLabel: 'Speaker 1', name: '__operator__' }])).toBe(0)
    const untouched = await id.labelSessionWindow('import:b', windowFor(3), 'import')
    expect(untouched).toMatchObject({ source: 'cluster' })
    expect(untouched?.echo).toBeFalsy()

    expect(id.createSession('live:mic')).toBe(true)
    for (let i = 0; i < 3; i++) await id.observeSessionOperatorWindow('live:mic', windowFor(4), 'live')
    expect(id.snapshotSession('live:mic')).not.toBeNull()
    await expect(id.labelSessionWindow('import:b', windowFor(4), 'import')).resolves.toMatchObject({ echo: true })
    expect(id.listProfiles()).toEqual([])
    expect(createExtractor).toHaveBeenCalledTimes(1)
  })

  it('snapshotting a normal terminal session flushes its qualified operator buffer', async () => {
    const id = makeId()
    expect(id.createSession('live:a')).toBe(true)
    for (let i = 0; i < 3; i++) await id.observeSessionOperatorWindow('live:a', windowFor(4), 'live')
    expect(id.snapshotSession('live:a')).not.toBeNull()

    const fresh = makeId()
    expect(fresh.createSession('live:b')).toBe(true)
    await expect(fresh.labelSessionWindow('live:b', windowFor(4), 'live')).resolves.toMatchObject({ echo: true })
  })

  it('resolves screen and roster attendee names on real live:<startedAt> sessions without leaking to imports', async () => {
    let clock = 5_000
    const id = makeId({ now: () => clock })
    const liveKey = 'live:1796050000000'
    expect(id.createSession(liveKey)).toBe(true)
    expect(id.createSession('import:job-check')).toBe(true)

    replaceRosterCandidates(['Nia Quill', 'Orin Pell'])
    for (let t = 2_000; t <= 10_000; t += 200) {
      noteScreenScores({
        platform: 'darwin',
        bundleId: 'com.microsoft.teams2',
        title: 'Microsoft Teams',
        permission: 'granted',
        screenContextOn: true,
        excluded: false,
        privateWindow: false,
        scores: [{ name: 'Nia Q', score: 0.92 }],
        at: t
      })
    }

    await id.labelSessionWindow(liveKey, windowFor(0), 'live')
    clock = 9_000
    const second = await id.labelSessionWindow(liveKey, windowFor(0), 'live')
    expect(second).toMatchObject({ name: 'Speaker 1', displayName: 'Nia Quill', source: 'cluster' })

    const liveSessionId = keyedRosterSession(liveKey)
    expect(
      attributeWindowSpeaker({
        sessionId: liveSessionId,
        clusterLabel: 'Speaker 2',
        windowName: 'Orin',
        activeAtMs: 11_000,
        speechStartMs: 10_900,
        speechEndMs: 11_100
      })
    ).toBe('Speaker 2')
    expect(
      attributeWindowSpeaker({
        sessionId: liveSessionId,
        clusterLabel: 'Speaker 2',
        windowName: 'Orin',
        activeAtMs: 12_000,
        speechStartMs: 11_900,
        speechEndMs: 12_100
      })
    ).toBe('Orin Pell')

    clock = 13_000
    const orinLabel = await id.labelSessionWindow(liveKey, windowFor(2), 'live')
    expect(orinLabel).toMatchObject({ name: 'Speaker 2', displayName: 'Orin Pell', source: 'cluster' })

    // Removing Orin Pell from the active roster clears the binding on the live:<startedAt> session.
    replaceRosterCandidates(['Nia Quill'])
    clock = 15_000
    const afterLeave = await id.labelSessionWindow(liveKey, windowFor(2), 'live')
    expect(afterLeave?.displayName).not.toBe('Orin Pell')

    // Import sessions never receive screen or roster display names.
    const imported = await id.labelSessionWindow('import:job-check', windowFor(0), 'import')
    expect(imported).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(imported?.displayName).toBeUndefined()
  })

  it('uses Outlook invitation attendees to recover noisy OCR labels and never displays garbled OCR prefixes', async () => {
    let clock = 5_000
    const id = makeId({ now: () => clock })
    const liveKey = 'live:1796051000000'
    expect(id.createSession(liveKey)).toBe(true)

    try {
      replaceRosterCandidates([])
      setActiveMeetingContext({ operatorName: 'Tony', attendees: ['Marie Laurent', 'Paul Martin'] })
      for (let t = 2_000; t <= 10_000; t += 200) {
        noteScreenScores({
          platform: 'darwin',
          bundleId: 'com.microsoft.teams2',
          title: 'Microsoft Teams',
          permission: 'granted',
          screenContextOn: true,
          excluded: false,
          privateWindow: false,
          scores: [{ name: '# XYwp TSP Par of Marie Laurent', score: 0.92 }],
          at: t
        })
      }
      await id.labelSessionWindow(liveKey, windowFor(0), 'live')
      clock = 9_000
      const resolved = await id.labelSessionWindow(liveKey, windowFor(0), 'live')
      expect(resolved).toMatchObject({ name: 'Speaker 1', displayName: 'Marie Laurent', source: 'cluster' })

      // Without an Outlook invite or roster match, the garbled OCR label must never surface.
      clearActiveMeetingState()
      resetScreenSpeakers()
      const freshKey = 'live:1796052000000'
      expect(id.createSession(freshKey)).toBe(true)
      clock = 5_000
      for (let t = 2_000; t <= 10_000; t += 200) {
        noteScreenScores({
          platform: 'darwin',
          bundleId: 'com.microsoft.teams2',
          title: 'Microsoft Teams',
          permission: 'granted',
          screenContextOn: true,
          excluded: false,
          privateWindow: false,
          scores: [{ name: '# XYwp TSP Par of Marie Laurent', score: 0.92 }],
          at: t
        })
      }
      await id.labelSessionWindow(freshKey, windowFor(1), 'live')
      clock = 9_000
      const cleanFallback = await id.labelSessionWindow(freshKey, windowFor(1), 'live')
      expect(cleanFallback?.name).toBe('Speaker 1')
      expect(cleanFallback?.displayName).toBeUndefined()
    } finally {
      clearActiveMeetingState()
    }
  })

  it('attributes 1-on-1 calendar attendee to Speaker 1, stops when Speaker 2 joins, and works while extractor is unavailable', async () => {
    noteRecording(true, 1796050009999, 1796050009999)
    const invite = { operatorName: 'Quinn Host', attendees: ['Sera Voss'], subject: 'Acme review' }
    pinRecordingInvite(1796050009999, invite)
    noteCallWindowTitles(['Acme review | Microsoft Teams'])
    setActiveMeetingContext({ operatorName: 'Quinn Host', attendees: ['Sera Voss'] })
    const id = makeId()
    const liveKey = 'live:1796050009999'
    expect(id.createSession(liveKey)).toBe(true)

    const first = await id.labelSessionWindow(liveKey, windowFor(0), 'live')
    expect(first).toMatchObject({ name: 'Speaker 1', displayName: 'Sera Voss', source: 'cluster' })

    // Safety invariant: the instant a second distinct voice cluster joins, stop assuming 1-on-1.
    const second = await id.labelSessionWindow(liveKey, windowFor(3), 'live')
    expect(second).toMatchObject({ name: 'Speaker 2', source: 'cluster' })
    expect(second?.displayName).toBeUndefined()

    // Fallback when speaker-embedding extractor is unavailable during a 1-on-1 meeting.
    const noExtractor = createSpeakerId({
      createExtractor: () => null,
      storePath: () => join(dir, 'voiceprints-no-ex.json')
    })
    expect(noExtractor.createSession('live:1796050010000')).toBe(true)
    const fallback = await noExtractor.labelSessionWindow('live:1796050010000', windowFor(0), 'live')
    expect(fallback).toMatchObject({ name: 'Speaker 1', displayName: 'Sera Voss', source: 'cluster' })

    // Without a 1-on-1 attendee, missing extractor still degrades cleanly to null.
    clearActiveMeetingState()
    expect(await noExtractor.labelSessionWindow('live:1796050010000', windowFor(0), 'live')).toBeNull()
    noteRecording(false)
  })
})
