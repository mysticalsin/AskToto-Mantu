import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  nativeImage: {},
  desktopCapturer: { getSources: vi.fn(async () => []) },
  systemPreferences: { getMediaAccessStatus: () => 'denied' },
  powerMonitor: { on() {} }
}))
vi.mock('../../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  auditTeamsRoster: vi.fn()
}))

import { createSpeakerId } from '../../speaker-id'
import { ingestMeetingSnapshot, meetingReaderArmed, releaseMeetingSpeakerReader } from './meeting-ui-session'
import { labelVoiceCluster, LIVE_ROSTER_SESSION, resetTeamsRosterSession } from './roster-session'

const MINA = 'Mina Cho'
const LIVE = LIVE_ROSTER_SESSION

function embeddingFor(axis: number): Float32Array {
  const embedding = new Float32Array(8)
  embedding[axis] = 1
  embedding[7] = 0.1
  return embedding
}

function tile(atMs: number, name: string) {
  return {
    atMs,
    platform: 'darwin' as const,
    title: 'Zoom Meeting',
    nodes: [{ role: 'group', description: `${name}, speaking`, children: [{ name }] }]
  }
}

let dir = ''

afterEach(() => {
  releaseMeetingSpeakerReader()
  resetTeamsRosterSession()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('live labels keep the cluster key', () => {
  it('puts the window name on the display and leaves words, time, and Speaker n alone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'metis-spk-'))
    let now = 5_000
    const id = createSpeakerId({
      createExtractor: () => ({
        compute: async (samples: Float32Array) => (samples.length ? embeddingFor(Math.round(samples[0])) : null)
      }),
      storePath: () => join(dir, 'voiceprints.json'),
      canSaveVoiceprints: () => false,
      now: () => now
    })
    ingestMeetingSnapshot(tile(4_500, MINA))
    ingestMeetingSnapshot(tile(4_800, MINA))
    const line = {
      speaker: 'them' as const,
      text: 'We should ship the roster before Friday.',
      t: 5_000,
      name: 'Speaker 1'
    }
    const before = JSON.stringify(line)
    const first = await id.labelWindow(Float32Array.from([0, 0.5, 0.5]))
    expect(first?.name).toBe('Speaker 1')
    expect(first?.displayName).toBeUndefined()
    now = 6_000
    const second = await id.labelWindow(Float32Array.from([0, 0.5, 0.5]))
    expect(second?.name).toBe('Speaker 1')
    expect(second?.displayName).toBe(MINA)
    expect(JSON.stringify(line)).toBe(before)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(MINA)

    expect(id.createSession('import-job')).toBe(true)
    const keyed = await id.labelSessionWindow('import-job', Float32Array.from([1, 0.5, 0.5]), 'import')
    expect(keyed?.name).toBe('Speaker 1')
    expect(keyed?.displayName).toBeUndefined()
    expect(id.disposeSession('import-job')).toBe(true)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(MINA)

    now = 5_000 + 31 * 60_000
    const afterGap = await id.labelWindow(Float32Array.from([0, 0.5, 0.5]))
    expect(afterGap?.name).toBe('Speaker 1')
    expect(afterGap?.displayName).toBeUndefined()
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    expect(meetingReaderArmed()).toBe(false)

    id.resetSession()
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })
})
