import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MeetingUiSnapshot } from '@shared/speaker-attribution'
import { labelVoiceCluster, LIVE_ROSTER_SESSION, resetTeamsRosterSession } from './roster-session'
import {
  bindMeetingClock,
  bindMeetingOcr,
  bindMeetingUiRead,
  enableMeetingUiPollForTests,
  ingestMeetingSnapshot,
  meetingReaderArmed,
  noteLiveSpeakerWindow,
  releaseMeetingSpeakerReader,
  rememberLocalSpeakerNames,
  speakerPollDelayMs
} from './meeting-ui-session'

const MINA = 'Mina Cho'
const JULES = 'Jules Berger'
const SAM = 'Sam Okonkwo'
const LIVE = LIVE_ROSTER_SESSION

function tile(atMs: number, name: string): MeetingUiSnapshot {
  return {
    atMs,
    platform: 'darwin',
    title: 'Zoom Meeting',
    nodes: [{ role: 'group', description: `${name}, speaking`, children: [{ name }] }]
  }
}

afterEach(() => {
  vi.useRealTimers()
  releaseMeetingSpeakerReader()
  resetTeamsRosterSession()
})

describe('meeting window reader', () => {
  it('backs off from one second to five, then fifteen', () => {
    expect(speakerPollDelayMs(0)).toBe(1_000)
    expect(speakerPollDelayMs(1)).toBe(5_000)
    expect(speakerPollDelayMs(2)).toBe(15_000)
    expect(speakerPollDelayMs(Number.NaN)).toBe(1_000)
    expect(speakerPollDelayMs(-1)).toBe(1_000)
  })

  it('binds the active speaker through the shared binding after two voice windows', () => {
    ingestMeetingSnapshot(tile(4_500, MINA))
    ingestMeetingSnapshot(tile(4_800, MINA))
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    noteLiveSpeakerWindow('Speaker 1', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe(MINA)
  })

  it('does not give Speaker 2 a sample Speaker 1 already overlapped', () => {
    ingestMeetingSnapshot(tile(1_000, MINA))
    ingestMeetingSnapshot(tile(1_100, MINA))
    noteLiveSpeakerWindow('Speaker 1', 1_000)
    noteLiveSpeakerWindow('Speaker 2', 2_000)
    noteLiveSpeakerWindow('Speaker 2', 2_500)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
  })

  it('does not bind Speaker 2 from samples at or before Speaker 1', () => {
    ingestMeetingSnapshot(tile(800, MINA))
    ingestMeetingSnapshot(tile(900, MINA))
    ingestMeetingSnapshot(tile(1_000, MINA))
    noteLiveSpeakerWindow('Speaker 1', 1_000)
    noteLiveSpeakerWindow('Speaker 2', 2_000)
    noteLiveSpeakerWindow('Speaker 2', 2_400)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
  })

  it('does not copy the local profile name onto a remote cluster', () => {
    rememberLocalSpeakerNames(['  Mina Cho  ', MINA])
    ingestMeetingSnapshot(tile(4_500, MINA))
    ingestMeetingSnapshot(tile(4_800, MINA))
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    noteLiveSpeakerWindow('Speaker 1', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('ignores a snapshot where two people are marked speaking', () => {
    ingestMeetingSnapshot({
      atMs: 4_500,
      title: 'Zoom Meeting',
      nodes: [
        { description: `${MINA}, speaking`, children: [{ name: MINA }] },
        { description: `${JULES}, speaking`, children: [{ name: JULES }] }
      ]
    })
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    noteLiveSpeakerWindow('Speaker 1', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('uses on-device OCR only when the accessibility tree has no speaker', async () => {
    const ocrCalls: string[] = []
    bindMeetingUiRead(async () => ({ atMs: 4_500, title: 'Zoom Meeting', nodes: [{ name: 'Mute' }] }))
    bindMeetingOcr(async (hint) => {
      ocrCalls.push(hint.title ?? '')
      return [{ atMs: hint.atMs, kind: 'caption', name: SAM, text: 'The Windows build is ready now.' }]
    })
    bindMeetingClock(() => 5_000)
    enableMeetingUiPollForTests()
    vi.useFakeTimers()
    noteLiveSpeakerWindow('Speaker 2', 5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ocrCalls).toEqual(['Zoom Meeting'])
    noteLiveSpeakerWindow('Speaker 2', 5_200)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    bindMeetingClock(() => 6_500)
    bindMeetingUiRead(async () => ({ atMs: 6_200, title: 'Zoom Meeting', nodes: [{ name: 'Mute' }] }))
    await vi.advanceTimersByTimeAsync(1_000)
    noteLiveSpeakerWindow('Speaker 2', 6_500)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(SAM)
  })

  it('stops polling when listening goes idle and drops a late read', async () => {
    let started = false
    let resolveRead: (snapshot: MeetingUiSnapshot | null) => void = () => undefined
    bindMeetingUiRead(
      () =>
        new Promise<MeetingUiSnapshot | null>((resolve) => {
          started = true
          resolveRead = (snapshot) => resolve(snapshot)
        })
    )
    bindMeetingOcr(async () => [])
    let now = 10_000
    bindMeetingClock(() => now)
    enableMeetingUiPollForTests()
    vi.useFakeTimers()
    noteLiveSpeakerWindow('Speaker 1', now)
    expect(meetingReaderArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(started).toBe(true)
    releaseMeetingSpeakerReader()
    resolveRead(tile(11_000, JULES))
    await vi.advanceTimersByTimeAsync(0)
    noteLiveSpeakerWindow('Speaker 1', 11_000)
    noteLiveSpeakerWindow('Speaker 1', 12_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')

    now = 20_000
    bindMeetingClock(() => now)
    enableMeetingUiPollForTests()
    bindMeetingUiRead(async () => null)
    noteLiveSpeakerWindow('Speaker 1', now)
    expect(meetingReaderArmed()).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    now += 21_000
    await vi.advanceTimersByTimeAsync(5_000)
    expect(meetingReaderArmed()).toBe(false)
  })

  it('does not start the poll under vitest until a test asks for it', () => {
    noteLiveSpeakerWindow('Speaker 1', 1_000)
    expect(meetingReaderArmed()).toBe(false)
  })

  it('does not bind one sample twice, or two samples that name different people', () => {
    ingestMeetingSnapshot(tile(4_800, MINA))
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    noteLiveSpeakerWindow('Speaker 1', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
    ingestMeetingSnapshot(tile(4_500, MINA))
    ingestMeetingSnapshot(tile(4_700, JULES))
    noteLiveSpeakerWindow('Speaker 2', 5_000)
    noteLiveSpeakerWindow('Speaker 2', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
  })

  it('does not copy a local profile when only the case differs', () => {
    rememberLocalSpeakerNames(['mina cho'])
    ingestMeetingSnapshot(tile(4_500, MINA))
    ingestMeetingSnapshot(tile(4_800, MINA))
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    noteLiveSpeakerWindow('Speaker 1', 6_000)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('ignores an empty cluster, a non-finite time, and a malformed snapshot', () => {
    expect(() => ingestMeetingSnapshot({ atMs: Number.NaN, nodes: [] })).not.toThrow()
    expect(() => ingestMeetingSnapshot({ atMs: 1, nodes: [null as never] })).not.toThrow()
    noteLiveSpeakerWindow('', 1_000)
    noteLiveSpeakerWindow('Speaker 1', Number.NaN)
    expect(meetingReaderArmed()).toBe(false)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('does not capture the screen when the accessibility tree already names the speaker', async () => {
    const ocrCalls: string[] = []
    bindMeetingUiRead(async () => tile(4_500, MINA))
    bindMeetingOcr(async () => {
      ocrCalls.push('captured')
      return []
    })
    bindMeetingClock(() => 5_000)
    enableMeetingUiPollForTests()
    vi.useFakeTimers()
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ocrCalls).toEqual([])
  })

  it('keeps the fast poll when the window is open but OCR fails, and backs off when the read throws', async () => {
    let reads = 0
    bindMeetingUiRead(async () => {
      reads += 1
      return { atMs: 4_000, title: 'Zoom Meeting', nodes: [{ name: 'Mute' }] }
    })
    bindMeetingOcr(async () => {
      throw new Error('ocr down')
    })
    bindMeetingClock(() => 5_000)
    enableMeetingUiPollForTests()
    vi.useFakeTimers()
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toBe(2)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')

    reads = 0
    releaseMeetingSpeakerReader()
    enableMeetingUiPollForTests()
    bindMeetingUiRead(async () => {
      reads += 1
      if (reads === 1) throw new Error('helper down')
      return null
    })
    bindMeetingClock(() => 8_000)
    noteLiveSpeakerWindow('Speaker 1', 8_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toBe(2)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(reads).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toBe(3)
  })

  it('does not bind when OCR returns two names or no lines', async () => {
    bindMeetingUiRead(async () => ({ atMs: 4_500, title: 'Zoom Meeting', nodes: [{ name: 'Mute' }] }))
    bindMeetingOcr(async () => [
      { atMs: 4_500, kind: 'caption', name: MINA, text: 'Ship the roster before Friday.' },
      { atMs: 4_500, kind: 'caption', name: JULES, text: 'The Windows build is ready now.' }
    ])
    bindMeetingClock(() => 5_000)
    enableMeetingUiPollForTests()
    vi.useFakeTimers()
    noteLiveSpeakerWindow('Speaker 1', 5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    noteLiveSpeakerWindow('Speaker 1', 5_200)
    bindMeetingClock(() => 6_500)
    bindMeetingUiRead(async () => ({ atMs: 6_200, title: 'Zoom Meeting', nodes: [{ name: 'Mute' }] }))
    await vi.advanceTimersByTimeAsync(1_000)
    noteLiveSpeakerWindow('Speaker 1', 6_500)
    expect(labelVoiceCluster(LIVE, 'Speaker 1')).toBe('Speaker 1')
  })

  it('keeps five transcript lines byte-identical while the display labels are right', () => {
    const turns: Array<[string, string]> = [
      ['Speaker 1', MINA],
      ['Speaker 2', JULES],
      ['Speaker 1', MINA],
      ['Speaker 3', SAM],
      ['Speaker 2', JULES]
    ]
    const lines = turns.map(([cluster], index) => ({
      speaker: 'them' as const,
      text: `Turn ${index} stays byte for byte.`,
      t: 20_000 + index * 5_000,
      name: cluster
    }))
    const before = JSON.stringify(lines)
    let at = 20_000
    for (const [cluster, name] of turns) {
      ingestMeetingSnapshot(tile(at, name))
      ingestMeetingSnapshot(tile(at + 200, name))
      noteLiveSpeakerWindow(cluster, at + 400)
      noteLiveSpeakerWindow(cluster, at + 900)
      at += 5_000
    }
    expect(JSON.stringify(lines)).toBe(before)
    expect(lines.map((line) => line.name)).toEqual(turns.map(([cluster]) => cluster))
    expect(turns.every(([cluster, name]) => labelVoiceCluster(LIVE, cluster) === name)).toBe(true)
  })
})
