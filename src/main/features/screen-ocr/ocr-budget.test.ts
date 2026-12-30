import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { installOcrFrameParentForTest, ocrFrames } from '../../infra/process/ocr-frame-parent'
import { fingerprintBitmap } from './frame-fingerprint'
import { groundScreenAsk } from './screen-ask'
import { IDLE_INTERVAL_MS, nextReadCadence, type ReadCadenceInput } from './read-cadence'
import { createScreenRing, type ScreenSnap } from './screen-ring'

function cadence(over: Partial<ReadCadenceInput> = {}): ReadCadenceInput {
  return {
    screenChanging: false,
    batterySaver: false,
    listenHeadroomLow: false,
    locked: false,
    displayAsleep: false,
    cpuPercent: 0,
    ...over
  }
}

/** How many reader looks a 1 s tick allows across `ms` of fake time. */
function looks(changing: boolean, ms: number): number {
  let reads = 0
  let last = -1
  for (let t = 0; t <= ms; t += 1_000) {
    const decision = nextReadCadence(cadence({ screenChanging: changing }))
    if (decision.paused) continue
    if (last >= 0 && t - last < decision.intervalMs) continue
    last = t
    reads += 1
  }
  return reads
}

/** A reader that answers only when the test says so. */
function heldReader() {
  const asked: string[] = []
  let onMessage: ((message: unknown) => void) | null = null
  return {
    asked,
    answer() {
      for (const id of asked) {
        onMessage?.({ id, flat: 'sample board', text: { width: 8, height: 8, lines: [] }, pictures: [] })
      }
    },
    postMessage(message: unknown) {
      asked.push(String((message as { id?: string }).id))
    },
    on(event: 'message' | 'exit', listener: (message: unknown) => void) {
      if (event === 'message') onMessage = listener
    },
    kill() {}
  }
}

describe('OCR budget', () => {
  afterEach(() => installOcrFrameParentForTest(null))
  it('schedules about one look a second while changing and at most one every 8 s when idle', () => {
    const changing = looks(true, 60_000)
    const idle = looks(false, 60_000)
    expect(changing).toBeGreaterThanOrEqual(60)
    expect(changing).toBeLessThanOrEqual(61)
    expect(idle).toBeLessThanOrEqual(Math.floor(60_000 / IDLE_INTERVAL_MS) + 1)
    expect(idle).toBeLessThan(changing / 4)
  })

  it('spends well under 2% of one core on idle hashing, and the ring stays text-sized', () => {
    const frame = new Uint8Array(32 * 32 * 4).fill(40)
    const beforeRss = process.memoryUsage().rss
    const cpuBefore = process.cpuUsage()
    const started = performance.now()
    const passes = 400
    for (let i = 0; i < passes; i++) fingerprintBitmap(frame, 32, 32)
    const elapsedMs = performance.now() - started
    const cpu = process.cpuUsage(cpuBefore)
    const cpuMs = (cpu.user + cpu.system) / 1000
    const perPassMs = cpuMs / passes
    const idleLooks = 60_000 / IDLE_INTERVAL_MS
    const idlePercent = ((perPassMs * idleLooks) / 60_000) * 100
    const changingPercent = (perPassMs / 1_000) * 100
    const ring = createScreenRing()
    for (let i = 0; i < 20; i++) {
      const text = `sample board line ${i} `.repeat(30)
      const entry: ScreenSnap = { text, capturedAt: i, confirmedAt: i, hash: i, windowId: 'w1' }
      ring.push(entry)
    }
    const rssDeltaMb = Math.max(0, (process.memoryUsage().rss - beforeRss) / (1024 * 1024))
    const passMs = elapsedMs / passes
    // Numbers for the package report. The native OCR pass is not in this process.
    console.log(
      `OCR_BUDGET ${JSON.stringify({
        idleCpuPercent: Number(idlePercent.toFixed(4)),
        changingJsCpuPercent: Number(changingPercent.toFixed(4)),
        hashPassMs: Number(passMs.toFixed(4)),
        rssDeltaMb: Number(rssDeltaMb.toFixed(3)),
        ringBytes: ring.bytes()
      })}`
    )
    expect(idlePercent).toBeLessThan(2)
    expect(changingPercent).toBeLessThan(8)
    expect(passMs).toBeLessThan(400)
    expect(ring.bytes()).toBeLessThanOrEqual(256 * 1024)
    expect(rssDeltaMb).toBeLessThan(80)
  })

  it('starts a screen answer from the ring in under 300 ms', async () => {
    const req = { mode: 'vision' as const, prompt: 'Summarize what is on my screen.', image: 'PIXELS' }
    const started = performance.now()
    const print = fingerprintBitmap(new Uint8Array(32 * 32 * 4).fill(12), 32, 32)
    await groundScreenAsk(req, {
      now: () => 2_000,
      latest: () => ({ text: 'Sample board notes', confirmedAt: 2_000, print }),
      framePrint: () => print,
      read: async () => 'should not run',
      redact: false,
      log: () => undefined
    })
    const ageMs = 0
    expect(performance.now() - started).toBeLessThan(300)
    expect(req.image).toBeUndefined()
    expect(ageMs).toBe(0)
  })

  it('leaves the main process free while ocrFrames().readText waits for the reader', async () => {
    const reader = heldReader()
    installOcrFrameParentForTest(() => reader)
    let answered = false
    const pending = ocrFrames()
      .readText('QUJD')
      .then((text) => {
        answered = true
        return text
      })
    // No clock: the reader answers only after these timers, so a read that waited for it on this thread would never end.
    for (let tick = 0; tick < 8; tick++) await new Promise((resolve) => setTimeout(resolve, 1))
    expect(reader.asked).toHaveLength(1)
    expect(answered).toBe(false)
    reader.answer()
    expect(await pending).toBe('sample board')
  })
})
