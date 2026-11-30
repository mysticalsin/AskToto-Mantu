import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  auditTeamsRoster: vi.fn()
}))

import { createSpeakerId, type SpeakerLabel } from './speaker-id'
import { type SpeakerClusterer } from './speaker-cluster'
import { createRosterTable, type RosterLog } from '../../teams-presence/src/call-roster'
import {
  attributeWindowSpeaker,
  clearTeamsRosterBindings,
  createTeamsRosterFeed,
  labelVoiceCluster,
  resetTeamsRosterSession,
  type TeamsRosterFetch
} from './features/speaker-attribution/roster-session'
import * as rosterSession from './features/speaker-attribution/roster-session'

const NIA = 'Nia Quill'
const ORIN = 'Orin Pell'
const PAT = 'Pat Lee'
const REQ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const OID_A = 'person-nia'
const TID = 'tenant-north'
const CALL_A = 'call-north'
const BASE = 'https://presence.invalid'
const LIVE = 'roster-live'
const KEYED = 'keyed:import-job'
const IDLE_MS = 12 * 60 * 60 * 1000

interface WindowRead {
  sessionId: string
  clusterLabel: string
  windowName: string
  activeAtMs: number
  speechStartMs: number
  speechEndMs: number
}

type Correct = (sessionId: string, clusterLabel: string, name: string) => void
type Remap = (sessionId: string, mapping: ReadonlyMap<string, string>) => void

function readOf(
  clusterLabel: string,
  windowName: string,
  activeAtMs: number,
  speechStartMs = activeAtMs - 50,
  speechEndMs = activeAtMs + 50,
  sessionId = LIVE
): string {
  const read: WindowRead = { sessionId, clusterLabel, windowName, activeAtMs, speechStartMs, speechEndMs }
  return (attributeWindowSpeaker as (input: WindowRead) => string)(read)
}

function bindingApi(): { correct: Correct; remap: Remap } {
  const mod = rosterSession as typeof rosterSession & {
    noteRosterCorrection?: Correct
    remapRosterBindings?: Remap
  }
  if (!mod.noteRosterCorrection || !mod.remapRosterBindings) throw new Error('roster binding api missing')
  return { correct: mod.noteRosterCorrection, remap: mod.remapRosterBindings }
}

function person(id: string, displayName: string): unknown {
  return {
    changeType: 'created',
    resourceUrl: `/communications/calls/${CALL_A}/participants/${id}`,
    resourceData: { id, info: { identity: { user: { displayName } } }, isInLobby: false }
  }
}

function embeddingFor(axis: number): Float32Array {
  const embedding = new Float32Array(8)
  embedding[axis] = 1
  embedding[7] = 0.1
  return embedding
}

function windowFor(axis: number): Float32Array {
  return Float32Array.from([axis, 0.5, 0.5])
}

function core(label: SpeakerLabel | null): { name?: string; source?: string; similarity?: number; echo: boolean } {
  return {
    name: label?.name,
    source: label?.source,
    similarity: label?.similarity,
    echo: label?.echo === true
  }
}

let dir: string

function makeId(clusterer?: SpeakerClusterer, now?: () => number) {
  return createSpeakerId({
    createExtractor: () => ({
      compute: async (samples: Float32Array) => (samples.length ? embeddingFor(Math.round(samples[0])) : null)
    }),
    storePath: () => join(dir, 'voiceprints.json'),
    canSaveVoiceprints: () => false,
    now,
    clusterer
  })
}

async function publish(names: string[]): Promise<void> {
  const fetchImpl: TeamsRosterFetch = async () => ({
    status: 200,
    body: { requestId: REQ_A, names, count: names.length, ended: false }
  })
  const feed = createTeamsRosterFeed({
    poll: false,
    fetchImpl,
    audit: () => undefined,
    log: () => undefined
  })
  feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
  expect(await feed.pullOnce()).toBe('applied')
}

beforeEach(() => {
  resetTeamsRosterSession()
  dir = mkdtempSync(join(tmpdir(), 'roster-bind-'))
})

afterEach(() => {
  resetTeamsRosterSession()
  rmSync(dir, { recursive: true, force: true })
})

describe('roster bindings stay on the live session', () => {
  it('binds only after two overlapping reads and refuses a second cluster the same name', async () => {
    await publish([NIA, ORIN])
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 5_000, 1_000, 2_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', Number.NaN)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 1_500, 2_000, 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 1_000, 1_000, 1_000)).toBe(NIA)
    expect(readOf('Speaker 2', 'Nia Q', 2_000, 1_000, 2_000)).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    expect(labelVoiceCluster(KEYED, 'Speaker 2')).toBe('Speaker 2')
    expect(readOf('Speaker 3', 'Nia Q', 3_000, 2_900, 3_100, KEYED)).toBe('Speaker 3')
    expect(readOf('Speaker 3', 'Nia Q', 4_000, 3_900, 4_100, KEYED)).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    expect(readOf('Speaker 3', 'Nia Q', 5_000)).toBe('Speaker 3')
    expect(readOf('Speaker 3', 'Nia Q', 6_000)).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe('Speaker 3')
    expect(readOf('Speaker 2', 'Mute', 7_000)).toBe(NIA)
    expect(readOf('Speaker 2', 'Orin', 8_000, 1_000, 1_100)).toBe(NIA)
  })

  it('unbinds a cluster when a later overlapping read names someone else', async () => {
    await publish([NIA, ORIN])
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(readOf('Speaker 2', 'Orin', 3_000)).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Orin', 4_000)).toBe(ORIN)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(ORIN)
    expect(labelVoiceCluster(KEYED, 'Speaker 2')).toBe('Speaker 2')
  })

  it('lets a user correction win over a later roster read', async () => {
    await publish([NIA, ORIN])
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    const { correct } = bindingApi()
    correct(LIVE, 'Speaker 2', 'x')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    correct(LIVE, 'Speaker 2', 'pat@quill')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    correct(KEYED, 'Speaker 2', PAT)
    expect(labelVoiceCluster(KEYED, 'Speaker 2')).toBe('Speaker 2')
    correct(LIVE, 'Speaker 2', PAT)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(PAT)
    expect(readOf('Speaker 2', 'Orin', 3_000)).toBe(PAT)
    expect(readOf('Speaker 2', 'Orin', 4_000)).toBe(PAT)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(PAT)
  })

  it('moves a binding with mergePass and drops it when the merged names disagree', async () => {
    await publish([NIA, ORIN])
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    const { remap } = bindingApi()
    remap(LIVE, new Map([['Speaker 2', 'Speaker 1']]))
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(readOf('Speaker 4', 'Orin', 3_000)).toBe('Speaker 4')
    expect(readOf('Speaker 4', 'Orin', 4_000)).toBe(ORIN)
    remap(
      LIVE,
      new Map([
        ['Speaker 1', 'Speaker 1'],
        ['Speaker 4', 'Speaker 1']
      ])
    )
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    expect(labelVoiceCluster(LIVE, 'Speaker 4')).toBe('Speaker 4')
  })

  it('keeps a correction when mergePass folds that cluster into another', async () => {
    await publish([NIA, ORIN])
    const { correct, remap } = bindingApi()
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)
    correct(LIVE, 'Speaker 2', PAT)
    remap(
      LIVE,
      new Map([
        ['Speaker 1', 'Speaker 1'],
        ['Speaker 2', 'Speaker 1']
      ])
    )
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(PAT)
    expect(readOf('Speaker 1', 'Orin', 3_000)).toBe(PAT)
  })
})

describe('speaker-id applies the roster as a display label only', () => {
  it('leaves keyed import sessions on Speaker n', async () => {
    await publish([NIA])
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)
    const id = makeId()
    expect(id.createSession('import-job')).toBe(true)
    const live = await id.labelWindow(windowFor(0))
    expect(live).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(live?.displayName).toBe(NIA)
    const keyed = await id.labelSessionWindow('import-job', windowFor(1), 'import')
    expect(keyed).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(keyed?.displayName).toBeUndefined()
    expect(JSON.stringify(keyed)).not.toContain(NIA)
    id.disposeSession('import-job')
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(NIA)
  })

  it('keeps transcript identity when a roster display name is attached', async () => {
    const plain = makeId()
    const windows = [windowFor(0), windowFor(3), windowFor(0)]
    const before = []
    for (const samples of windows) before.push(await plain.labelWindow(samples))
    await publish([NIA, ORIN])
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)
    const named = makeId()
    const after = []
    for (const samples of windows) after.push(await named.labelWindow(samples))
    expect(after.map(core)).toEqual(before.map(core))
    expect(after[0]?.displayName).toBe(NIA)
    expect(after[1]?.displayName).toBeUndefined()
    expect(before[0]?.displayName).toBeUndefined()
    expect(JSON.stringify(after.map(core))).not.toContain(NIA)
  })

  it('shows a correction on the display label and keeps the Speaker n key', async () => {
    const id = makeId()
    await publish([NIA])
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)
    bindingApi().correct(LIVE, 'Speaker 1', PAT)
    const label = await id.labelWindow(windowFor(0))
    expect(label?.name).toBe('Speaker 1')
    expect(label?.displayName).toBe(PAT)
    expect(readOf('Speaker 1', 'Nia Q', 3_000)).toBe(PAT)
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: PAT }])).toBe(0)
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: NIA, name: PAT }])).toBe(0)
  })

  it('remaps bindings from the live mergePass map', () => {
    const mapping = new Map<string, string>([
      ['Speaker 1', 'Speaker 1'],
      ['Speaker 2', 'Speaker 1']
    ])
    const clusterer: SpeakerClusterer = {
      assign: () => ({ label: 'Speaker 1', isNew: false, similarity: 1, uncertain: false }),
      size: () => 1,
      centroid: () => null,
      mergePass: () => mapping,
      reset: () => undefined
    }
    const id = makeId(clusterer)
    return publish([NIA]).then(() => {
      expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
      expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
      expect(id.finalizeSession()).toEqual(mapping)
      expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(NIA)
      expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
      expect(id.createSession('import-job')).toBe(true)
      expect(id.finalizeSessionByKey('import-job')).toEqual(new Map())
      expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(NIA)
    })
  })

  it('clears live bindings on discard, reset, and the silence gap', async () => {
    let now = 10_000
    const id = makeId(undefined, () => now)
    await id.labelWindow(windowFor(0))
    await publish([NIA])
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)
    now += 30 * 60_000 + 1
    await id.labelWindow(windowFor(0))
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')

    expect(readOf('Speaker 1', 'Nia Q', 3_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 4_000)).toBe(NIA)
    id.resetSession()
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')

    expect(readOf('Speaker 1', 'Nia Q', 5_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 6_000)).toBe(NIA)
    id.discardSession()
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    clearTeamsRosterBindings(LIVE)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('does not attach roster displayName or buffer embeddings when cluster assignment is uncertain', async () => {
    await publish([NIA])
    expect(readOf('Speaker 1', 'Nia Q', 1_000)).toBe('Speaker 1')
    expect(readOf('Speaker 1', 'Nia Q', 2_000)).toBe(NIA)

    let nextUncertain = true
    let nextLabel = 'Speaker 1'
    const canSave = vi.fn(() => false)
    const clusterer: SpeakerClusterer = {
      assign: () => ({
        label: nextLabel,
        isNew: false,
        similarity: nextUncertain ? 0.42 : 0.85,
        uncertain: nextUncertain
      }),
      size: () => 2,
      centroid: () => null,
      mergePass: () => new Map(),
      reset: () => undefined
    }
    const id = createSpeakerId({
      createExtractor: () => ({
        compute: async (samples: Float32Array) => (samples.length ? embeddingFor(Math.round(samples[0])) : null)
      }),
      storePath: () => join(dir, 'voiceprints.json'),
      canSaveVoiceprints: canSave,
      clusterer
    })

    for (let i = 0; i < 3; i++) {
      const res = await id.labelWindow(windowFor(0))
      expect(res).toEqual({ name: 'Speaker 1', source: 'cluster', similarity: 0.42 })
      expect(res?.displayName).toBeUndefined()
    }
    nextLabel = 'Unknown speaker'
    for (let i = 0; i < 3; i++) {
      const res = await id.labelWindow(windowFor(1))
      expect(res).toEqual({ name: 'Unknown speaker', source: 'cluster', similarity: 0.42 })
      expect(res?.displayName).toBeUndefined()
    }

    canSave.mockClear()
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: NIA }])).toBe(0)
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Unknown speaker', name: NIA }])).toBe(0)
    expect(canSave).not.toHaveBeenCalled()

    nextUncertain = false
    nextLabel = 'Speaker 1'
    for (let i = 0; i < 3; i++) {
      const res = await id.labelWindow(windowFor(0))
      expect(res?.displayName).toBe(NIA)
    }
    canSave.mockClear()
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: NIA }])).toBe(0)
    expect(canSave).toHaveBeenCalledTimes(1)
  })
})

describe('roster feed and call table', () => {
  it('starts the confirmation over when a person leaves and rejoins', async () => {
    let names = [NIA, ORIN]
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_A, names, count: names.length, ended: false }
      }),
      audit: () => undefined,
      log: () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('applied')
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    names = [ORIN]
    expect(await feed.pullOnce()).toBe('applied')
    names = [NIA, ORIN]
    expect(await feed.pullOnce()).toBe('applied')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', -50, -100, 0)).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    feed.stop()
  })

  it('keeps a correction after that roster name leaves and refuses a stolen name', async () => {
    let names = [NIA, ORIN]
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({
        status: 200,
        body: { requestId: REQ_A, names, count: names.length, ended: false }
      }),
      audit: () => undefined,
      log: () => undefined
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(await feed.pullOnce()).toBe('applied')
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(readOf('Speaker 3', 'Orin', 3_000)).toBe('Speaker 3')
    expect(readOf('Speaker 3', 'Orin', 4_000)).toBe(ORIN)
    bindingApi().correct(LIVE, 'Speaker 2', PAT)
    names = [ORIN]
    expect(await feed.pullOnce()).toBe('applied')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(PAT)
    expect(readOf('Speaker 3', '   ', 5_000)).toBe(ORIN)
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe(ORIN)
    feed.stop()
  })

  it('unbinds a cluster that claims a name already held by another cluster', async () => {
    await publish([NIA, ORIN])
    expect(readOf('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(readOf('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(readOf('Speaker 3', 'Orin', 3_000)).toBe('Speaker 3')
    expect(readOf('Speaker 3', 'Orin', 4_000)).toBe(ORIN)
    expect(readOf('Speaker 3', 'Nia Q', 5_000)).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe('Speaker 3')
    expect(readOf('Speaker 3', 'Nia Q', 6_000)).toBe('Speaker 3')
  })

  it('does not schedule a poll when the caller turns polling off', () => {
    let scheduled = 0
    const feed = createTeamsRosterFeed({
      poll: false,
      fetchImpl: async () => ({ status: 403, body: { state: 'refused' } }),
      audit: () => undefined,
      log: () => undefined,
      schedule: () => {
        scheduled += 1
        return () => undefined
      }
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    expect(scheduled).toBe(0)
    feed.stop()
  })

  it('skips a poll tick while a request is already in flight', async () => {
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = () => resolve()
    })
    const ticks: Array<() => void> = []
    const feed = createTeamsRosterFeed({
      fetchImpl: async () => {
        calls += 1
        await gate
        return { status: 200, body: { requestId: REQ_A, names: [NIA], count: 1, ended: false } }
      },
      audit: () => undefined,
      log: () => undefined,
      schedule: (fn) => {
        ticks.push(fn)
        return () => undefined
      }
    })
    feed.start({ requestId: REQ_A, baseUrl: BASE, token: 'token-nia-secret' })
    const fire = ticks[0]
    expect(fire).toEqual(expect.any(Function))
    fire()
    fire()
    expect(calls).toBe(1)
    release()
    for (let i = 0; i < 8; i++) await Promise.resolve()
    fire()
    expect(calls).toBe(2)
    feed.stop()
  })

  it('deletes an ended call after it is read and does not bring the people back', () => {
    const logs: RosterLog[] = []
    let now = 5_000
    const table = createRosterTable(
      (entry) => logs.push(entry),
      () => now
    )
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, person('p-nia', NIA), now)
    now = 9_000
    table.end(CALL_A)
    expect(table.records(CALL_A)).toEqual([])
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 200,
      body: { requestId: REQ_A, names: [], count: 0, ended: true }
    })
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 403,
      body: { state: 'refused' }
    })
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, person('p-nia', NIA), now + 1)
    expect(table.records(CALL_A)).toEqual([])
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID }).status).toBe(403)
    expect(JSON.stringify(logs)).not.toContain(NIA)
  })

  it('ends an idle call on the next read so the desktop can drop it', () => {
    const logs: RosterLog[] = []
    let now = 5_000
    const table = createRosterTable(
      (entry) => logs.push(entry),
      () => now
    )
    table.grant(CALL_A, { requestId: REQ_A, oid: OID_A, tid: TID })
    table.apply(CALL_A, person('p-nia', NIA), now)
    now += IDLE_MS + 1
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 200,
      body: { requestId: REQ_A, names: [], count: 0, ended: true }
    })
    expect(table.read({ requestId: REQ_A, oid: OID_A, tid: TID })).toEqual({
      status: 403,
      body: { state: 'refused' }
    })
    expect(table.records(CALL_A)).toEqual([])
    expect(JSON.stringify(logs)).not.toContain(NIA)
  })
})
