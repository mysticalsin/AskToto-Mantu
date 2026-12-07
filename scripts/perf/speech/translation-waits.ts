import { vi } from 'vitest'
import { createTranslationChannels } from '../../../src/main/features/translation/translation-channel'

/**
 * Queue wait of the real translation channel in front of a fixed 800 ms translator.
 * No prompt leaves the process. An unusable rate or an empty burst is an empty series.
 */
export async function translationWaits(linesPerMin: number, count?: number): Promise<number[]> {
  const raw = count === undefined ? linesPerMin : count
  const n = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0
  if (!Number.isFinite(linesPerMin) || linesPerMin <= 0 || n === 0) return []
  vi.useFakeTimers()
  vi.setSystemTime(0)
  const waits: number[] = []
  const arrivals = new Map<string, number>()
  const channels = createTranslationChannels({
    readTarget: () => 'fr',
    translate(request) {
      const now = Date.now()
      const items = request.lines ?? [{ utteranceId: request.utteranceId }]
      for (const item of items) {
        const arrivedAt = arrivals.get(item.utteranceId) ?? now
        waits.push(Math.max(0, now - arrivedAt))
      }
      return new Promise((resolveWait) => {
        setTimeout(
          () =>
            resolveWait(
              request.lines
                ? { kind: 'lines', lines: request.lines.map(() => ({ text: 'ok', lowConfidence: false })) }
                : { kind: 'ok', text: 'ok', lowConfidence: false }
            ),
          800
        )
      })
    },
    push: { segment() {}, retract() {}, reset() {}, status() {} },
    log() {}
  })
  const frame = { processId: 1, routingId: 1 }
  const scope = { tenantId: 'fixture-tenant', userId: 'fixture-user', sessionId: 'fixture-session' }
  const gap = 60_000 / linesPerMin
  try {
    for (let i = 0; i < n; i++) {
      const delta = i * gap - Date.now()
      if (delta > 0) await vi.advanceTimersByTimeAsync(delta)
      const utteranceId = `u${i}`
      arrivals.set(utteranceId, Date.now())
      channels.onUtterance(frame, 1, {
        scope,
        utteranceId,
        revision: 1,
        state: 'final',
        text: `line ${i}`,
        lang: 'en'
      })
    }
    await vi.advanceTimersByTimeAsync(60_000)
  } finally {
    channels.closeAll()
    vi.useRealTimers()
  }
  return waits
}
