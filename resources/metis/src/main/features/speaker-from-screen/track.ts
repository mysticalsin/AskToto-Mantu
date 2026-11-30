/** Short memory so a one-frame flicker does not become a speaking event. */

export interface SpeakerEvent {
  t: number
  name: string
  confidence: number
}

export interface ScoreSample {
  name: string
  score: number
}

export const SMOOTH_WINDOW = 5
export const SMOOTH_HITS = 3
export const SMOOTH_ON = 0.45
/** A gap longer than this starts the ring memory clean. Stored events stay. */
export const SMOOTH_GAP_MS = 1_500

export interface ScoreTracker {
  push(scores: readonly ScoreSample[], t: number): SpeakerEvent[]
  reset(): void
}

function clamp01(score: number): number {
  if (!Number.isFinite(score)) return 0
  return Math.max(0, Math.min(1, score))
}

export function createScoreTracker(): ScoreTracker {
  const history = new Map<string, number[]>()
  const active = new Map<string, boolean>()
  let lastT = Number.NaN

  return {
    reset() {
      history.clear()
      active.clear()
      lastT = Number.NaN
    },
    push(scores, t) {
      if (!Number.isFinite(t)) return []
      if (Number.isFinite(lastT) && t - lastT > SMOOTH_GAP_MS) {
        history.clear()
        active.clear()
      }
      lastT = t
      const rows = new Map<string, number>()
      for (const sample of scores) {
        const name = sample.name.trim()
        if (!name || name.length > 80) continue
        const score = clamp01(sample.score)
        const prior = rows.get(name) ?? 0
        if (score > prior) rows.set(name, score)
      }
      for (const name of history.keys()) {
        if (!rows.has(name)) rows.set(name, 0)
      }
      const events: SpeakerEvent[] = []
      for (const [name, score] of rows) {
        const buf = history.get(name) ?? []
        buf.push(score)
        while (buf.length > SMOOTH_WINDOW) buf.shift()
        history.set(name, buf)
        const highs = buf.filter((n) => n >= SMOOTH_ON).length
        const lows = buf.filter((n) => n < SMOOTH_ON).length
        const was = active.get(name) === true
        let on = was
        if (!was && highs >= SMOOTH_HITS) on = true
        if (was && lows >= SMOOTH_HITS) on = false
        active.set(name, on)
        if (!on) continue
        const mean = buf.reduce((sum, n) => sum + n, 0) / buf.length
        events.push({ t, name, confidence: mean })
      }
      return events
    }
  }
}
