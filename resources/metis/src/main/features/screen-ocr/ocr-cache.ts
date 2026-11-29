/**
 * One OCR read of a frame is enough. A follow-up on the same screenshot must not start the helper again.
 * A failed read is not kept, so a later try can run. A few frames stay, oldest first out.
 */
export function ocrFrameKey(image: string): string {
  const n = image.length
  return `${n}:${image.slice(0, 48)}:${image.slice(-48)}`
}

export function createOcrReadCache<T>(max = 4): {
  read(image: string, run: (image: string) => Promise<T | null>): Promise<T | null>
} {
  const kept = new Map<string, T>()
  const inflight = new Map<string, Promise<T | null>>()
  return {
    async read(image, run) {
      const key = ocrFrameKey(image)
      const hit = kept.get(key)
      if (hit !== undefined) {
        kept.delete(key)
        kept.set(key, hit)
        return hit
      }
      const flight = inflight.get(key)
      if (flight) return flight
      const pending = run(image).then((result) => {
        inflight.delete(key)
        if (result != null) {
          kept.set(key, result)
          while (kept.size > max) {
            const oldest = kept.keys().next().value
            if (oldest === undefined) break
            kept.delete(oldest)
          }
        }
        return result
      })
      inflight.set(key, pending)
      return pending
    }
  }
}
