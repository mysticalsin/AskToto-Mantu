/**
 * Lifecycle wiring for Resonant dictation capabilities (R8, R9, R13, R15, R16).
 *
 * Keeps `src/main/index.ts` and `dictation-memory-wiring.ts` untouched while wiring
 * `ClipRecoveryStore`, `VoiceInsightsStore`, `MediaAutoPauseController`, `AudioHealthMonitor`,
 * and `registerDictationResonantIpc` cleanly from `owner-session-wiring.ts`.
 */
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import {
  AudioHealthMonitor,
  ClipRecoveryStore,
  MediaAutoPauseController,
  VoiceInsightsStore,
  decodePcm16Wav,
  type DictationResonantPorts,
  type SurroundingContext
} from '../features/dictation'
import { registerDictationResonantIpc } from '../ipc/dictation-resonant-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { parakeetTranscribe } from '../parakeet'
import type { SettingsObservation } from '../settings-observation'

export interface DictationResonantWiringDeps {
  readonly ipcMain: Pick<IpcMain, 'handle'>
  readonly authorizeSender: AuthorizeSender
  readonly requireAuth: () => boolean
  readonly userDataPath: () => string
  readonly readSettings: () => SettingsObservation | null
  readonly transcribeClip?: (
    audio: Uint8Array,
    opts: { readonly engine: string; readonly language: string; readonly sampleRate: number }
  ) => Promise<string>
  readonly readSurrounding?: () => SurroundingContext | null
}

export interface DictationResonantWiring {
  readonly clipRecovery: ClipRecoveryStore
  readonly voiceInsights: VoiceInsightsStore
  readonly mediaAutoPause: MediaAutoPauseController
  readonly audioHealth: AudioHealthMonitor
  readonly ports: DictationResonantPorts
}

export function bootstrapDictationResonant(deps: DictationResonantWiringDeps): DictationResonantWiring {
  const dictationSettings = () => deps.readSettings()?.settings.voiceActions?.dictation

  const clipRecovery = new ClipRecoveryStore({
    rootDir: () => join(deps.userDataPath(), 'dictation-recovery'),
    enabled: () => dictationSettings()?.clipRecovery !== false
  })

  const voiceInsights = new VoiceInsightsStore({
    rootDir: () => join(deps.userDataPath(), 'dictation-insights'),
    enabled: () => dictationSettings()?.voiceInsights !== false
  })

  const mediaAutoPause = new MediaAutoPauseController({
    enabled: () => dictationSettings()?.mediaAutoPause === true
  })

  const audioHealth = new AudioHealthMonitor()

  const transcribeClip =
    deps.transcribeClip ??
    (async (
      audio: Uint8Array,
      opts: { readonly engine: string; readonly language: string; readonly sampleRate: number }
    ): Promise<string> => {
      const samples = decodePcm16Wav(audio)
      if (samples.length === 0) return ''
      const language = opts.language && opts.language !== 'auto' ? opts.language : undefined
      return parakeetTranscribe(samples, { priority: 'dictation', ...(language ? { language } : {}) })
    })

  registerDictationResonantIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    clipRecovery,
    voiceInsights,
    transcribeClip
  })

  // Quarantine any interrupted active dictation clip from a prior crash without blocking startup.
  void clipRecovery.quarantineInterruptedOnBoot().catch(() => undefined)

  const readSurrounding = (): SurroundingContext | null => {
    try {
      return deps.readSurrounding?.() ?? null
    } catch {
      return null
    }
  }

  const ports: DictationResonantPorts = {
    mediaAutoPause,
    audioHealth,
    voiceInsights,
    clipRecovery,
    readSurrounding,
    readSettings: () => {
      const d = dictationSettings()
      if (!d) return undefined
      return {
        mediaAutoPause: d.mediaAutoPause,
        audioHealthAlerts: d.audioHealthAlerts,
        smartSpacing: d.smartSpacing,
        polishLevels: d.polishLevels,
        emailSignOff: d.emailSignOff,
        smartLinks: d.smartLinks,
        voiceSnippets: d.voiceSnippets,
        clipRecovery: d.clipRecovery,
        voiceInsights: d.voiceInsights
      }
    }
  }

  return { clipRecovery, voiceInsights, mediaAutoPause, audioHealth, ports }
}
