/**
 * Times one short decode of the installed speech model, once per model and machine, so the model choice can
 * rest on this PC's real speed and not on its core count alone. Pure of Electron: see lifecycle/speech-speed-wiring.
 */
import type { SpeechSpeed } from '@shared/speech-model-choice'
import type { SpeechModelId } from '@shared/speech-model-table'

const SAMPLES_PER_MS = 16
const TIMED_RUNS = 2

export interface SpeechSpeedRecord extends SpeechSpeed {
  readonly cpu: string
  readonly cores: number
}

export interface SpeechSpeedCheckDeps {
  captureActive: () => boolean
  /** 16 kHz mono speech. */
  clip: () => Promise<Float32Array>
  liveModel: () => Promise<{ modelId: SpeechModelId; transcribe: (samples: Float32Array) => Promise<string> } | null>
  machine: () => { cpu: string; cores: number }
  now: () => number
  read: () => Promise<SpeechSpeedRecord | null>
  write: (record: SpeechSpeedRecord) => Promise<void>
}

export type SpeechSpeedOutcome =
  | { outcome: 'measured' | 'already'; record: SpeechSpeedRecord }
  | { outcome: 'busy' | 'no-model' | 'failed' }

export function createSpeechSpeedCheck(deps: SpeechSpeedCheckDeps): () => Promise<SpeechSpeedOutcome> {
  return async () => {
    if (deps.captureActive()) return { outcome: 'busy' }
    try {
      const live = await deps.liveModel()
      if (!live) return { outcome: 'no-model' }
      const machine = deps.machine()
      const stored = await deps.read()
      if (stored?.modelId === live.modelId && stored.cpu === machine.cpu && stored.cores === machine.cores) {
        return { outcome: 'already', record: stored }
      }
      const clip = await deps.clip()
      // The first run loads the model, so it is not timed. The faster timed run is the less disturbed one.
      let fastest = Number.POSITIVE_INFINITY
      for (let run = 0; run <= TIMED_RUNS; run++) {
        if (deps.captureActive()) return { outcome: 'busy' }
        const started = deps.now()
        // A copy each time: the recognizer host may take the buffer away.
        const text = await live.transcribe(clip.slice())
        if (!text.trim()) return { outcome: 'failed' }
        if (run > 0) fastest = Math.min(fastest, deps.now() - started)
      }
      if (deps.captureActive()) return { outcome: 'busy' }
      const record = {
        modelId: live.modelId,
        realTimeFactor: fastest / (clip.length / SAMPLES_PER_MS),
        ...machine
      }
      await deps.write(record)
      return { outcome: 'measured', record }
    } catch {
      return { outcome: 'failed' }
    }
  }
}
