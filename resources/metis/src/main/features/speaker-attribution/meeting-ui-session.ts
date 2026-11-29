/**
 * Meeting-window samples for the live Listen session.
 * The samples are not a name store. `attributeWindowSpeaker` is the only binder.
 * The poll runs only after a live voice window, backs off when no meeting window
 * is open, and stops when listening goes idle or the session is cleared.
 */
import {
  parseMeetingUi,
  type MeetingUiSnapshot,
  type ParsedMeetingUi,
  type SpeakerObservation
} from '@shared/speaker-attribution'
import { foldSpeakerName } from '@shared/speaker-attribution/names'
import { startSpeakerAttributionPoll } from '../../infra/scheduler/speaker-attribution-poll'
import { readMeetingWindowOcr } from '../../meeting-ui-ocr'
import { attributeWindowSpeaker, LIVE_ROSTER_SESSION } from './roster-bindings'
import { readPlatformMeetingUi } from './platform-reader'

const MAX_OBS = 40
const MAX_AGE_MS = 20 * 60_000
const SPEECH_PAD_MS = 1_500
const LISTEN_IDLE_MS = 20_000
const POLL_FAST_MS = 1_000
const POLL_MID_MS = 5_000
const POLL_SLOW_MS = 15_000

interface Sample {
  atMs: number
  name: string
}

type MeetingRead = () => Promise<MeetingUiSnapshot | null>
type OcrRead = (hint: { atMs: number; title?: string }) => Promise<SpeakerObservation[]>

let generation = 0
let observations: Sample[] = []
let fed = new Set<string>()
let localNames: string[] = []
let stopPoll: (() => void) | null = null
let reading = false
let misses = 0
let lastLiveAt = 0
let lastNotedCluster = ''
let lastNotedAtMs = Number.NEGATIVE_INFINITY
let pollInTests = false
let nowFn: () => number = () => Date.now()
let readMeetingUi: MeetingRead = () => readPlatformMeetingUi()
let readOcr: OcrRead = (hint) => readMeetingWindowOcr(hint)

/** 1s, then 5s, then 15s after consecutive misses. A found window resets to 1s. */
export function speakerPollDelayMs(consecutiveMisses: number): number {
  if (!Number.isFinite(consecutiveMisses) || consecutiveMisses <= 0) return POLL_FAST_MS
  if (consecutiveMisses === 1) return POLL_MID_MS
  return POLL_SLOW_MS
}

/** Tests arm the poll under fake timers. Production ignores this. */
export function enableMeetingUiPollForTests(): void {
  if (!process.env.VITEST) return
  pollInTests = true
}

/** Tests replace the window reader so the poll never spawns a helper. */
export function bindMeetingUiRead(read: MeetingRead | null): void {
  readMeetingUi = read ?? (() => readPlatformMeetingUi())
}

/** Tests replace the on-device OCR fallback. Null restores the screen OCR service. */
export function bindMeetingOcr(read: OcrRead | null): void {
  readOcr = read ?? ((hint) => readMeetingWindowOcr(hint))
}

export function bindMeetingClock(now: (() => number) | null): void {
  nowFn = now ?? (() => Date.now())
}

/** Profile names that must not be copied onto a remote cluster. */
export function rememberLocalSpeakerNames(names: readonly string[]): void {
  const next: string[] = []
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed || next.some((item) => foldSpeakerName(item) === foldSpeakerName(trimmed))) continue
    next.push(trimmed)
  }
  localNames = next.slice(0, 4)
}

export function meetingReaderArmed(): boolean {
  return stopPoll !== null
}

/** Drop samples and stop the poll. Roster bindings are cleared by the speaker session. */
export function releaseMeetingSpeakerReader(): void {
  generation += 1
  observations = []
  fed = new Set()
  localNames = []
  misses = 0
  lastLiveAt = 0
  lastNotedCluster = ''
  lastNotedAtMs = Number.NEGATIVE_INFINITY
  pollInTests = false
  reading = false
  stopPolling()
}

export function ingestMeetingSnapshot(snapshot: MeetingUiSnapshot): void {
  const name = activeSpeakerName(parseMeetingUi(snapshot))
  if (!name) return
  remember(Number.isFinite(snapshot.atMs) ? snapshot.atMs : 0, name)
}

/**
 * One live voice window. The newest unused meeting-window sample inside the pad
 * is one confirmation. A second agreeing sample binds through `attributeWindowSpeaker`.
 */
export function noteLiveSpeakerWindow(cluster: string, atMs: number): void {
  if (!cluster || !Number.isFinite(atMs)) return
  lastLiveAt = atMs
  arm()
  const switched = lastNotedCluster.length > 0 && lastNotedCluster !== cluster
  const pad = atMs - SPEECH_PAD_MS
  const fromMs = switched ? Math.max(pad, lastNotedAtMs) : pad
  const sample = latestUnfed(fromMs, atMs, switched && lastNotedAtMs >= pad)
  lastNotedCluster = cluster
  lastNotedAtMs = atMs
  if (!sample) return
  rememberFed(`${sample.atMs}|${sample.name}`)
  attributeWindowSpeaker({
    sessionId: LIVE_ROSTER_SESSION,
    clusterLabel: cluster,
    windowName: sample.name,
    activeAtMs: sample.atMs,
    speechStartMs: atMs - SPEECH_PAD_MS,
    speechEndMs: atMs,
    source: 'meeting-ui'
  })
}

function rememberFed(key: string): void {
  fed.add(key)
  if (fed.size <= 200) return
  const live = new Set<string>()
  for (const sample of observations) {
    const item = `${sample.atMs}|${sample.name}`
    if (fed.has(item)) live.add(item)
  }
  fed = live
}

function latestUnfed(fromMs: number, toMs: number, exclusiveFrom: boolean): Sample | null {
  let best: Sample | null = null
  for (const sample of observations) {
    const after = exclusiveFrom ? sample.atMs > fromMs : sample.atMs >= fromMs
    if (!after || sample.atMs > toMs) continue
    if (fed.has(`${sample.atMs}|${sample.name}`)) continue
    if (!best || sample.atMs >= best.atMs) best = sample
  }
  return best
}

function remember(atMs: number, name: string): void {
  if (localNames.some((item) => foldSpeakerName(item) === foldSpeakerName(name))) return
  observations.push({ atMs, name })
  const cutoff = atMs - MAX_AGE_MS
  observations = observations.filter((item) => item.atMs >= cutoff && atMs - item.atMs >= -1_000)
  if (observations.length > MAX_OBS) observations.splice(0, observations.length - MAX_OBS)
}

function activeSpeakerName(parsed: ParsedMeetingUi): string | null {
  const tiles = uniqueNames(parsed.observations.filter((item) => item.kind === 'tile'))
  if (tiles.length > 1) return null
  if (tiles.length === 1) return tiles[0]
  const captions = uniqueNames(parsed.observations.filter((item) => item.kind === 'caption'))
  if (captions.length === 1) return captions[0]
  return null
}

function uniqueNames(items: readonly SpeakerObservation[]): string[] {
  const names: string[] = []
  for (const item of items) {
    if (!names.some((name) => foldSpeakerName(name) === foldSpeakerName(item.name))) names.push(item.name)
  }
  return names
}

function listening(): boolean {
  if (!lastLiveAt) return false
  return nowFn() - lastLiveAt <= LISTEN_IDLE_MS
}

function stopPolling(): void {
  if (!stopPoll) return
  stopPoll()
  stopPoll = null
}

function arm(): void {
  if (process.env.VITEST && !pollInTests) return
  if (stopPoll || !lastLiveAt) return
  stopPoll = startSpeakerAttributionPoll(() => runTick(), () => speakerPollDelayMs(misses))
}

async function runTick(): Promise<void> {
  if (!listening()) {
    stopPolling()
    return
  }
  if (reading) return
  reading = true
  const gen = generation
  let hit = false
  try {
    const snapshot = await readMeetingUi()
    if (gen !== generation || !listening()) return
    if (snapshot) {
      hit = true
      const name = activeSpeakerName(parseMeetingUi(snapshot))
      if (name) remember(snapshot.atMs, name)
      else await rememberOcr(snapshot, gen)
    }
  } catch {
    hit = false
  } finally {
    reading = false
    if (gen === generation && listening()) misses = hit ? 0 : misses + 1
  }
}

async function rememberOcr(snapshot: MeetingUiSnapshot, gen: number): Promise<void> {
  let observed: SpeakerObservation[] = []
  try {
    observed = await readOcr({ atMs: snapshot.atMs, title: snapshot.title })
  } catch {
    observed = []
  }
  if (gen !== generation || !listening()) return
  const name = activeSpeakerName({ app: 'unknown', roster: [], observations: observed })
  if (name) remember(snapshot.atMs, name)
}
