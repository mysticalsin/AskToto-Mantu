/** True when a Parakeet/Apple feed returned empty because echo-defense dropped operator bleed — not an engine stall. */
export function feedEmptyIsEcho(res: string | { text: string; name?: string; echo?: boolean }): boolean {
  return typeof res !== 'string' && res.echo === true && res.text === ''
}

/**
 * A partial is only a preview of a later window from the same speaker. Once that later window is queued,
 * decoding the preview delays the line that replaces it and can push a finished sentence out of the cap.
 * The newest partial for a speaker stays, so the first caption still appears before the turn ends.
 */
export function dropSupersededPartials<T extends { speaker: string; partial?: boolean }>(queue: readonly T[]): T[] {
  const latest = new Map<string, number>()
  queue.forEach((job, index) => latest.set(job.speaker, index))
  return queue.filter((job, index) => job.partial !== true || latest.get(job.speaker) === index)
}

/**
 * Exported for unit testing — the pure trim behind pushAudio's backpressure guard (1B.2a). Bounds the
 * queue to maxLen by dropping the oldest windows first, same as before — but a naive drop-the-front trim
 * can silently erase every queued window of one speaker's channel when the other channel produced a
 * longer burst just ahead of it (e.g. five consecutive THEM windows queued right before a stale YOU one)
 * even though there was still room to keep one of each. So the newest already-queued window of EACH
 * speaker present is protected from the trim. Previews are dropped before finished windows, so a caption
 * draft is what gives way when the recognizer falls behind.
 */
export function trimQueue<T extends { speaker: string; partial?: boolean }>(queue: readonly T[], maxLen: number): T[] {
  if (queue.length <= maxLen) return queue.slice()
  // Keep the newest finished window for each speaker. A later preview is only a copy of audio the
  // capture buffer still holds, so it must not take the place of a sentence that has already been cut.
  const protect = new Map<string, number>()
  queue.forEach((job, index) => {
    const current = protect.get(job.speaker)
    if (current === undefined || queue[current].partial === true || job.partial !== true) protect.set(job.speaker, index)
  })
  const protectedIdx = new Set(protect.values())
  let excess = queue.length - maxLen
  const drop = new Set<number>()
  const candidates = queue
    .map((job, index) => ({ index, partial: job.partial === true }))
    .filter((item) => !protectedIdx.has(item.index))
  const ordered = [...candidates.filter((item) => item.partial), ...candidates.filter((item) => !item.partial)]
  for (const item of ordered) {
    if (excess <= 0) break
    drop.add(item.index)
    excess -= 1
  }
  return queue.filter((_, index) => !drop.has(index))
}
