import { describe, expect, it } from 'vitest'
import { createSpeechSpeedCheck, type SpeechSpeedCheckDeps, type SpeechSpeedRecord } from './speech-speed-check'

/** A 4 s clip and a recognizer that takes the next listed time for each decode. */
function harness(times: number[], overrides: Partial<SpeechSpeedCheckDeps> = {}) {
  let clock = 0
  let stored: SpeechSpeedRecord | null = null
  const decoded: number[] = []
  const deps: SpeechSpeedCheckDeps = {
    captureActive: () => false,
    clip: async () => new Float32Array(4 * 16_000),
    liveModel: async () => ({
      modelId: 'whisper-base',
      transcribe: async (samples) => {
        const took = times[decoded.length] ?? 0
        decoded.push(samples.length)
        clock += took
        return 'Acme quarterly review'
      }
    }),
    machine: () => ({ cpu: 'Acme CPU', cores: 2 }),
    now: () => clock,
    read: async () => stored,
    write: async (record) => {
      stored = record
    },
    ...overrides
  }
  return { check: createSpeechSpeedCheck(deps), decoded, record: () => stored }
}

describe('speech speed check', () => {
  it('times the decode after the model has loaded and keeps the best of two runs', async () => {
    const { check, decoded, record } = harness([9000, 2000, 1000])
    expect((await check()).outcome).toBe('measured')
    expect(decoded).toHaveLength(3)
    expect(record()).toMatchObject({ modelId: 'whisper-base', realTimeFactor: 0.25, cpu: 'Acme CPU', cores: 2 })
  })

  it('measures once per model and machine', async () => {
    const { check, decoded } = harness([1, 1, 1])
    await check()
    expect((await check()).outcome).toBe('already')
    expect(decoded).toHaveLength(3)
  })

  it('keeps nothing when a meeting is on or starts during the check', async () => {
    const busy = harness([1], { captureActive: () => true })
    expect((await busy.check()).outcome).toBe('busy')
    expect(busy.decoded).toHaveLength(0)

    let asked = 0
    const interrupted = harness([1, 1, 1], { captureActive: () => ++asked > 1 })
    expect((await interrupted.check()).outcome).toBe('busy')
    expect(interrupted.record()).toBeNull()
  })

  it('keeps nothing without a model, after a failure or from an empty result', async () => {
    expect((await harness([], { liveModel: async () => null }).check()).outcome).toBe('no-model')
    const failing = harness([], {
      liveModel: async () => ({
        modelId: 'whisper-base',
        transcribe: async () => {
          throw new Error('helper stopped')
        }
      })
    })
    expect((await failing.check()).outcome).toBe('failed')
    const empty = harness([], { liveModel: async () => ({ modelId: 'whisper-base', transcribe: async () => '' }) })
    expect((await empty.check()).outcome).toBe('failed')
    expect(empty.record()).toBeNull()
  })
})
