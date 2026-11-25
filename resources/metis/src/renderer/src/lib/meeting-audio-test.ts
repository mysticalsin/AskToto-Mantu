import { acquireLoopback } from './listen-audio-recovery'
import type { MeetingAudioTestResult } from './loopback-self-test'

/**
 * The 3-second "Test meeting audio": a short tone plays on the default output and the loopback stream must hear
 * non-silent frames. Only a level is read; nothing is recorded, kept or sent, and every track, the tone and the
 * arm are released on every path. A capture that never started is blocked, not a hearing failure.
 */
export const MEETING_AUDIO_TEST_BUDGET_MS = 3000
export const SILENCE_PEAK = 0.002
const POLL_MS = 100

export interface LevelProbe {
  /** The largest absolute sample seen since the last call. */
  peak(): number
  close(): void
}

export interface MeetingAudioTestDeps {
  armAudio(armed: boolean): Promise<boolean>
  acquireLoopback(): Promise<MediaStream>
  createProbe(stream: MediaStream): LevelProbe
  playTone(): Promise<{ stop(): void }>
  wait(ms: number): Promise<void>
  now(): number
}

export function framePeak(samples: Float32Array): number {
  let peak = 0
  for (const v of samples) peak = Math.max(peak, Math.abs(v))
  return peak
}

function permissionError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError'
}

export async function runMeetingAudioTest(deps: MeetingAudioTestDeps): Promise<MeetingAudioTestResult> {
  let stream: MediaStream | null = null
  let probe: LevelProbe | null = null
  let tone: { stop(): void } | null = null
  try {
    if ((await deps.armAudio(true)) === false) return { state: 'blocked', reason: 'not-armed' }
    stream = await deps.acquireLoopback()
    probe = deps.createProbe(stream)
    tone = await deps.playTone()
    const started = deps.now()
    while (deps.now() - started < MEETING_AUDIO_TEST_BUDGET_MS) {
      await deps.wait(POLL_MS)
      if (probe.peak() > SILENCE_PEAK) return { state: 'passed' }
    }
    return { state: 'failed', reason: 'no-system-audio' }
  } catch (error) {
    return { state: 'blocked', reason: permissionError(error) ? 'permission' : 'unavailable' }
  } finally {
    tone?.stop()
    probe?.close()
    stream?.getTracks().forEach((t) => t.stop())
    await deps.armAudio(false).catch(() => false)
  }
}

/** Browser wiring: WebAudio tone to the default output, an analyser on the loopback stream. */
export function browserMeetingAudioDeps(): MeetingAudioTestDeps {
  let ctx: AudioContext | null = null
  const context = (): AudioContext => (ctx ??= new AudioContext())
  return {
    armAudio: (armed) => window.toto.armAudio(armed, 'self-test'),
    acquireLoopback,
    createProbe: (stream) => {
      const c = context()
      const analyser = c.createAnalyser()
      analyser.fftSize = 2048
      const source = c.createMediaStreamSource(stream)
      source.connect(analyser)
      const buf = new Float32Array(analyser.fftSize)
      let held = 0
      return {
        peak: () => {
          analyser.getFloatTimeDomainData(buf)
          held = Math.max(held * 0.5, framePeak(buf))
          return held
        },
        close: () => {
          source.disconnect()
          void c.close().catch(() => undefined)
          ctx = null
        }
      }
    },
    playTone: async () => {
      const c = context()
      if (c.state === 'suspended') await c.resume()
      const osc = c.createOscillator()
      const gain = c.createGain()
      osc.frequency.value = 440
      gain.gain.value = 0.2
      osc.connect(gain).connect(c.destination)
      osc.start()
      osc.stop(c.currentTime + 1.5)
      return {
        stop: () => {
          try {
            osc.stop()
          } catch {
            /* already stopped */
          }
        }
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now()
  }
}

export const runBrowserMeetingAudioTest = (): Promise<MeetingAudioTestResult> =>
  runMeetingAudioTest(browserMeetingAudioDeps())
