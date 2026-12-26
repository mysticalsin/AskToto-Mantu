/** True when a Parakeet/Apple feed returned empty because echo-defense dropped operator bleed — not an engine stall. */
export function feedEmptyIsEcho(res: string | { text: string; name?: string; echo?: boolean }): boolean {
  return typeof res !== 'string' && res.echo === true && res.text === ''
}

/** A preview is a copy of audio that a later window from the same speaker already carries. */
export function dropSupersededPartials<T extends { speaker: string; partial?: boolean }>(queue: readonly T[]): T[] {
  const latest = new Map<string, number>()
  queue.forEach((job, index) => latest.set(job.speaker, index))
  return queue.filter((job, index) => job.partial !== true || latest.get(job.speaker) === index)
}

/**
 * Bounds the queue to maxLen: previews go before finished windows, oldest first within each, and the newest
 * finished window of each speaker stays so a burst on one channel cannot erase the other.
 */
export function trimQueue<T extends { speaker: string; partial?: boolean }>(queue: readonly T[], maxLen: number): T[] {
  if (queue.length <= maxLen) return queue.slice()
  const protect = new Map<string, number>()
  queue.forEach((job, index) => {
    const kept = protect.get(job.speaker)
    if (kept === undefined || queue[kept].partial === true || job.partial !== true) protect.set(job.speaker, index)
  })
  const protectedIdx = new Set(protect.values())
  const candidates = queue.map((_, index) => index).filter((index) => !protectedIdx.has(index))
  const ordered = [
    ...candidates.filter((index) => queue[index].partial === true),
    ...candidates.filter((index) => queue[index].partial !== true)
  ]
  const drop = new Set(ordered.slice(0, queue.length - maxLen))
  return queue.filter((_, index) => !drop.has(index))
}

/** One captured window. A missing `partial` flag is a final. */
export interface QueuedWindow {
  speaker: string
  partial?: boolean
  audio: Float32Array
  startedAt?: number
}

/** One sample under the cloud session's 30 s push limit, so a held buffer is never rejected. */
const CLOUD_HOLD_MAX = 16_000 * 30 - 1

/**
 * Next window to decode. Skip a partial when a later final for that speaker is already queued.
 * Never skip a final and never reorder what remains.
 */
export function nextJob<T extends { speaker: string; partial?: boolean }>(queue: T[]): T | undefined {
  while (queue.length > 0) {
    const head = queue[0]
    if (head.partial !== true) break
    const finalQueued = queue.some((job, index) => index > 0 && job.speaker === head.speaker && job.partial !== true)
    if (!finalQueued) break
    queue.shift()
  }
  return queue.shift()
}

/**
 * Append one window. While `coalesce` is set, fold a non-partial frame into the latest earlier
 * non-partial frame of the same speaker. A same-speaker partial is a boundary: the search stops
 * so a newer final stays behind it. A merge that would pass `holdMax` starts a new frame, and
 * each speaker's samples stay in capture order.
 */
export function offerWindow<T extends QueuedWindow>(
  queue: T[],
  job: T,
  coalesce: boolean,
  holdMax = CLOUD_HOLD_MAX
): void {
  if (coalesce && job.partial !== true) {
    for (let index = queue.length - 1; index >= 0; index--) {
      const earlier = queue[index]
      if (earlier.speaker !== job.speaker) continue
      if (earlier.partial === true) break
      if (earlier.audio.length + job.audio.length > holdMax) break
      const merged = new Float32Array(earlier.audio.length + job.audio.length)
      merged.set(earlier.audio, 0)
      merged.set(job.audio, earlier.audio.length)
      earlier.audio = merged
      return
    }
  }
  queue.push(job)
}

/** Join a short frame onto the previous voiceprint and keep only the newest `cap` samples. */
export function stitchEmbed(previous: Float32Array | null | undefined, next: Float32Array, cap: number): Float32Array {
  if (cap <= 0) return next
  if (next.length > cap) return next.subarray(next.length - cap).slice()
  if (!previous || previous.length === 0) return next
  if (next.length === cap) return next.slice()
  const total = previous.length + next.length
  if (total <= cap) {
    const merged = new Float32Array(total)
    merged.set(previous, 0)
    merged.set(next, previous.length)
    return merged
  }
  const out = new Float32Array(cap)
  const takePrev = cap - next.length
  out.set(previous.subarray(previous.length - takePrev), 0)
  out.set(next, takePrev)
  return out
}

export interface EmbedRingBuffer {
  readonly capacity: number
  readonly length: number
  push(frame: Float32Array): void
  replace(frame: Float32Array): void
  read(): Float32Array
  clear(): void
}

/** Pre-allocated ring buffer for 100 ms cloud frames: zero allocations per frame, linear copy only on final embed. */
export function createEmbedRingBuffer(cap = 96_000): EmbedRingBuffer {
  const capacity = Math.max(0, Math.trunc(cap))
  const buf = new Float32Array(capacity)
  let writePos = 0
  let filled = 0
  const push = (frame: Float32Array): void => {
    if (capacity === 0 || frame.length === 0) return
    if (frame.length >= capacity) {
      buf.set(frame.subarray(frame.length - capacity), 0)
      writePos = 0
      filled = capacity
      return
    }
    const first = Math.min(frame.length, capacity - writePos)
    buf.set(frame.subarray(0, first), writePos)
    const rest = frame.length - first
    if (rest > 0) buf.set(frame.subarray(first), 0)
    writePos = (writePos + frame.length) % capacity
    filled = Math.min(capacity, filled + frame.length)
  }
  return {
    get capacity() {
      return capacity
    },
    get length() {
      return filled
    },
    push,
    replace(frame: Float32Array): void {
      writePos = 0
      filled = 0
      push(frame)
    },
    read(): Float32Array {
      if (filled === 0) return new Float32Array(0)
      const out = new Float32Array(filled)
      if (filled < capacity || writePos === 0) {
        out.set(buf.subarray(0, filled), 0)
      } else {
        const tail = capacity - writePos
        out.set(buf.subarray(writePos, capacity), 0)
        out.set(buf.subarray(0, writePos), tail)
      }
      return out
    },
    clear(): void {
      writePos = 0
      filled = 0
    }
  }
}

const recoveringChannels = new WeakMap<object, Set<string>>()

/** Channels whose PCM must stay in the renderer until that cloud track is open again. */
export function cloudHold(slot: object): Set<string> {
  let held = recoveringChannels.get(slot)
  if (!held) {
    held = new Set()
    recoveringChannels.set(slot, held)
  }
  return held
}

/** A new capture must not keep the previous meeting's reconnect hold or degraded note. */
export function clearCloudHold(slot: { current: unknown }): void {
  slot.current = null
  recoveringChannels.get(slot)?.clear()
}

/**
 * Next cloud frame to push. Partials and empty buffers are discarded. A recovering channel stays
 * queued, and a live channel behind it is still returned in capture order.
 */
export function takeCloudJob<T extends QueuedWindow>(queue: T[], held: ReadonlySet<string>): T | undefined {
  for (let index = 0; index < queue.length; ) {
    const job = queue[index]
    if (!job.audio?.length || job.partial === true) {
      queue.splice(index, 1)
      continue
    }
    if (held.has(job.speaker)) {
      index += 1
      continue
    }
    queue.splice(index, 1)
    return job
  }
  return undefined
}

/**
 * Jobs a cloud Stop can still dispatch. Audio held for a closed track stays queued, and this pump
 * will not take it, so it must not keep Stop inside the no-progress bound.
 */
export function unheldLength<T extends { speaker: string }>(queue: readonly T[], slot: object): number {
  const held = recoveringChannels.get(slot)
  if (!held || held.size === 0) return queue.length
  let pending = 0
  for (const job of queue) if (!held.has(job.speaker)) pending += 1
  return pending
}

/** Drop PCM held for a cloud reconnect once the route is no longer cloud, and release the hold. */
export function dropHeldCloudAudio<T extends { speaker: string }>(queue: T[], slot: object): T[] {
  const held = recoveringChannels.get(slot)
  if (!held || held.size === 0) return queue
  for (let index = queue.length - 1; index >= 0; index--) {
    if (held.has(queue[index].speaker)) queue.splice(index, 1)
  }
  held.clear()
  return queue
}

type CloudAttempt = {
  attempt: (code: string, epoch: number, otherwise: () => undefined) => void
}

/**
 * `recovering` true holds the channel. False means main gave up: drop only that channel's held
 * audio and let the caller try the on-device backup. Undefined means the track is open again.
 */
export function onCloudTrack(
  slot: object,
  queue: { speaker: string }[],
  channel: string,
  recovering: boolean | undefined,
  resume: () => void,
  epoch: number,
  onDevice: CloudAttempt
): void {
  const held = cloudHold(slot)
  if (recovering === true) {
    held.add(channel)
    return
  }
  const wasHeld = held.delete(channel)
  if (recovering === false) {
    if (wasHeld) {
      for (let index = queue.length - 1; index >= 0; index--) {
        if (queue[index].speaker === channel) queue.splice(index, 1)
      }
    }
    onDevice.attempt('TRANSPORT', epoch, () => undefined)
    return
  }
  resume()
}

/** Remember one accepted cloud push, and never recreate a set a newer session already cleared. */
export function trackCloudPush(
  pushesByEpoch: Map<number, Set<Promise<void>>>,
  epoch: number,
  push: Promise<void>
): void {
  const pushes = pushesByEpoch.get(epoch) ?? new Set<Promise<void>>()
  pushesByEpoch.set(epoch, pushes)
  pushes.add(push)
  void push.finally(() => {
    if (pushesByEpoch.get(epoch) !== pushes) return
    pushes.delete(push)
    if (pushes.size === 0) pushesByEpoch.delete(epoch)
  })
}
