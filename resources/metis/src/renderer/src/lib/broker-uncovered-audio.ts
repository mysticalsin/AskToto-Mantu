import type { CloudSpeechEvent } from '@shared/cloud-speech'
import type { Track } from '@shared/contracts/speech'

/**
 * PCM the broker accepted and no final has covered yet. Listen replays it on Parakeet when cloud speech
 * stops. A final removes every sample it covers, including after a gap, and leaves the uncovered head and tail.
 * The next chunk joins an open window only when it starts at that window's sample end.
 */

const SAMPLES_PER_MS = 16
const LOCAL_WINDOW_SAMPLES = 6 * 16_000
/** Same bound as the local decode queue: 32 windows of 6 seconds. Older audio is dropped first. */
const MAX_RETAINED_SAMPLES = LOCAL_WINDOW_SAMPLES * 32

export interface LocalDecodeWindow {
  audio: Float32Array
  speaker: 'you' | 'them'
  partial?: boolean
  startedAt?: number
}

type Chunk = { track: Track; start: number; samples: Float32Array }
type Range = [number, number]
type Ledger = { chunks: Chunk[]; covered: Map<Track, Range[]> }

const ledgers = new Map<string, Ledger>()

function ledgerFor(captureId: string): Ledger {
  const existing = ledgers.get(captureId)
  if (existing) return existing
  const created: Ledger = { chunks: [], covered: new Map() }
  ledgers.set(captureId, created)
  return created
}

function msToSample(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0) return 0
  return Math.round(ms * SAMPLES_PER_MS)
}

function addRange(ranges: Range[], start: number, end: number): void {
  ranges.push([start, end])
  ranges.sort((left, right) => left[0] - right[0])
  const merged: Range[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (!last || range[0] > last[1]) merged.push([range[0], range[1]])
    else last[1] = Math.max(last[1], range[1])
  }
  ranges.length = 0
  ranges.push(...merged)
}

function dropOldest(ledger: Ledger): void {
  let total = ledger.chunks.reduce((sum, chunk) => sum + chunk.samples.length, 0)
  while (total > MAX_RETAINED_SAMPLES && ledger.chunks.length > 0) {
    const extra = total - MAX_RETAINED_SAMPLES
    const oldest = ledger.chunks[0]
    const drop = Math.min(extra, oldest.samples.length)
    if (drop >= oldest.samples.length) ledger.chunks.shift()
    else {
      oldest.samples = oldest.samples.slice(drop)
      oldest.start += drop
    }
    total -= drop
  }
}

function sliceChunk(chunk: Chunk, start: number, end: number): Chunk {
  const offset = start - chunk.start
  return { track: chunk.track, start, samples: chunk.samples.slice(offset, offset + (end - start)) }
}

function rangeOverlaps(start: number, end: number, ranges: readonly Range[]): boolean {
  for (const [rangeStart, rangeEnd] of ranges) {
    if (rangeEnd <= start) continue
    if (rangeStart >= end) break
    return true
  }
  return false
}

/** Uncovered head and tail. A final may cover the middle or a later span, not only a prefix. */
function uncoveredPieces(chunk: Chunk, ranges: readonly Range[]): Chunk[] {
  const chunkEnd = chunk.start + chunk.samples.length
  if (!rangeOverlaps(chunk.start, chunkEnd, ranges)) return [chunk]
  const pieces: Chunk[] = []
  let cursor = chunk.start
  for (const [rangeStart, rangeEnd] of ranges) {
    if (rangeEnd <= cursor) continue
    if (rangeStart >= chunkEnd) break
    if (rangeStart > cursor) pieces.push(sliceChunk(chunk, cursor, rangeStart))
    cursor = Math.min(chunkEnd, Math.max(cursor, rangeEnd))
    if (cursor >= chunkEnd) break
  }
  if (cursor < chunkEnd) pieces.push(sliceChunk(chunk, cursor, chunkEnd))
  return pieces
}

function dropCovered(ledger: Ledger, track: Track): void {
  const ranges = ledger.covered.get(track)
  if (!ranges || ranges.length === 0) return
  const next: Chunk[] = []
  for (const chunk of ledger.chunks) {
    if (chunk.track === track) next.push(...uncoveredPieces(chunk, ranges))
    else next.push(chunk)
  }
  ledger.chunks = next
}

/** Remember one accepted broker frame. The copy outlives the worklet buffer and the sender queue. */
export function noteBrokerFrame(
  captureId: string,
  track: Track,
  sampleOffset: number,
  samples: Float32Array,
  length: number
): void {
  if (!captureId || (track !== 'microphone' && track !== 'system')) return
  if (!Number.isSafeInteger(sampleOffset) || sampleOffset < 0) return
  if (!Number.isSafeInteger(length) || length <= 0 || samples.length < length) return
  const copy = new Float32Array(length)
  copy.set(samples.subarray(0, length))
  const ledger = ledgerFor(captureId)
  ledger.chunks.push({ track, start: sampleOffset, samples: copy })
  dropCovered(ledger, track)
  dropOldest(ledger)
}

/** A final segment covers its sample range. Partials do not. */
export function noteBrokerFinal(captureId: string, event: CloudSpeechEvent): void {
  if (event.type !== 'segment' || event.segment.final !== true || event.captureId !== captureId) return
  const track = event.segment.stream.track
  if (track !== 'microphone' && track !== 'system') return
  const start = msToSample(event.segment.startMs)
  const end = msToSample(event.segment.endMs)
  if (end <= start) return
  const ledger = ledgerFor(captureId)
  const ranges = ledger.covered.get(track) ?? []
  addRange(ranges, start, end)
  ledger.covered.set(track, ranges)
  dropCovered(ledger, track)
}

export function uncoveredBrokerSamples(captureId: string): Float32Array[] {
  return ledgers.get(captureId)?.chunks.map((chunk) => chunk.samples) ?? []
}

export function releaseBrokerPcm(captureId: string | undefined): void {
  if (captureId) ledgers.delete(captureId)
}

function windowsFor(chunks: readonly Chunk[], startedAt: number | undefined): LocalDecodeWindow[] {
  const windows: LocalDecodeWindow[] = []
  const open = new Map<'you' | 'them', { window: LocalDecodeWindow; end: number }>()
  for (const chunk of chunks) {
    const speaker = chunk.track === 'system' ? 'them' : 'you'
    let offset = 0
    while (offset < chunk.samples.length) {
      const sampleAt = chunk.start + offset
      const current = open.get(speaker)
      const contiguous = current !== undefined && current.end === sampleAt
      const room = contiguous && current ? LOCAL_WINDOW_SAMPLES - current.window.audio.length : 0
      if (current && room > 0) {
        const take = Math.min(room, chunk.samples.length - offset)
        const merged = new Float32Array(current.window.audio.length + take)
        merged.set(current.window.audio, 0)
        merged.set(chunk.samples.subarray(offset, offset + take), current.window.audio.length)
        current.window.audio = merged
        current.end = sampleAt + take
        offset += take
        continue
      }
      const take = Math.min(LOCAL_WINDOW_SAMPLES, chunk.samples.length - offset)
      const created: LocalDecodeWindow = {
        audio: chunk.samples.slice(offset, offset + take),
        speaker,
        partial: false,
        startedAt
      }
      windows.push(created)
      open.set(speaker, { window: created, end: sampleAt + take })
      offset += take
    }
  }
  return windows
}

/**
 * Move uncovered broker PCM onto the local decode queue, then run the cancel-then-dispose path.
 * The queue receives the audio before those frames are discarded.
 */
export function retireBrokerForLocalDecode(
  controller: { cancel: () => Promise<unknown>; dispose: () => void } | null,
  captureId: string | undefined,
  startedAt: number | undefined,
  queue: LocalDecodeWindow[]
): Float32Array[] {
  const chunks = captureId ? (ledgers.get(captureId)?.chunks ?? []) : []
  if (captureId) ledgers.delete(captureId)
  const windows = windowsFor(chunks, startedAt)
  for (const job of windows) queue.push(job)
  if (controller) {
    void controller.cancel()
    controller.dispose()
  }
  return windows.map((job) => job.audio)
}
