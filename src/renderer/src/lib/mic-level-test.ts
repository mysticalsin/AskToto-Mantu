import { acquireInteractiveMic } from './input-mic-admission'
import { framePeak, SILENCE_PEAK, type LevelProbe } from './meeting-audio-test'

/**
 * The 3-second "Test" on a granted Microphone row in Settings: the microphone is opened through the same admission the
 * level meter uses, a level is read for three seconds, and everything is released. Only a level is read; nothing is
 * recorded, kept or sent. `heard` means the level moved, `silent` that the microphone opened but stayed quiet (the
 * person may simply not have spoken), `blocked` that it could not be opened at all.
 */
export const MIC_LEVEL_TEST_BUDGET_MS = 3000
const POLL_MS = 100

export type MicLevelTestResult = 'heard' | 'silent' | 'blocked'

export interface MicLevelTestDeps {
  /** Opens the microphone; `release` stops every track and gives the lease back. */
  open(): Promise<{ stream: MediaStream; release(): Promise<void> }>
  createProbe(stream: MediaStream): LevelProbe
  wait(ms: number): Promise<void>
  now(): number
  /** Called with each polled peak so the row can show a live level. */
  onLevel?(peak: number): void
}

export async function runMicLevelTest(deps: MicLevelTestDeps): Promise<MicLevelTestResult> {
  let capture: Awaited<ReturnType<MicLevelTestDeps['open']>> | null = null
  let probe: LevelProbe | null = null
  try {
    capture = await deps.open()
    probe = deps.createProbe(capture.stream)
    const started = deps.now()
    let loudest = 0
    while (deps.now() - started < MIC_LEVEL_TEST_BUDGET_MS) {
      await deps.wait(POLL_MS)
      const peak = probe.peak()
      loudest = Math.max(loudest, peak)
      deps.onLevel?.(peak)
    }
    return loudest > SILENCE_PEAK ? 'heard' : 'silent'
  } catch {
    return 'blocked'
  } finally {
    probe?.close()
    capture?.stream.getTracks().forEach((t) => t.stop())
    await capture?.release().catch(() => undefined)
  }
}

/** Browser wiring: the interactive-probe admission and an analyser on the stream. */
export function browserMicLevelDeps(onLevel?: (peak: number) => void): MicLevelTestDeps {
  return {
    open: async () => {
      const { stream, admission } = await acquireInteractiveMic({ audio: true }, 'conversation', 'application-probe')
      return { stream, release: () => admission.release() }
    },
    createProbe: (stream) => {
      const c = new AudioContext()
      void c.resume()
      const analyser = c.createAnalyser()
      analyser.fftSize = 2048
      const source = c.createMediaStreamSource(stream)
      source.connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      return {
        peak: () => {
          analyser.getFloatTimeDomainData(buf)
          return framePeak(buf)
        },
        close: () => {
          source.disconnect()
          void c.close().catch(() => undefined)
        }
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => performance.now(),
    onLevel
  }
}
