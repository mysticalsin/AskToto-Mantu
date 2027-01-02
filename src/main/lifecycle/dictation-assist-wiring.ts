/**
 * Lifecycle wiring for dictation assist capabilities (R8, R9, R13, R16).
 *
 * Keeps `src/main/index.ts` and `dictation-memory-wiring.ts` untouched while wiring
 * `VoiceInsightsStore`, `MediaAutoPauseController`, `AudioHealthMonitor`,
 * and `registerDictationAssistIpc` cleanly from `owner-session-wiring.ts`.
 */
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import {
  AudioHealthMonitor,
  MediaAutoPauseController,
  VoiceInsightsStore,
  type DictationAssistPorts,
  type SurroundingContext
} from '../features/dictation'
import { registerDictationAssistIpc } from '../ipc/dictation-assist-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import type { SettingsObservation } from '../settings-observation'

export interface DictationAssistWiringDeps {
  readonly ipcMain: Pick<IpcMain, 'handle'>
  readonly authorizeSender: AuthorizeSender
  readonly requireAuth: () => boolean
  readonly userDataPath: () => string
  readonly readSettings: () => SettingsObservation | null
  readonly readSurrounding?: () => SurroundingContext | null
}

export interface DictationAssistWiring {
  readonly voiceInsights: VoiceInsightsStore
  readonly mediaAutoPause: MediaAutoPauseController
  readonly audioHealth: AudioHealthMonitor
  readonly ports: DictationAssistPorts
}

export function bootstrapDictationAssist(deps: DictationAssistWiringDeps): DictationAssistWiring {
  const dictationSettings = () => deps.readSettings()?.settings.voiceActions?.dictation

  const voiceInsights = new VoiceInsightsStore({
    rootDir: () => join(deps.userDataPath(), 'dictation-insights'),
    enabled: () => dictationSettings()?.voiceInsights !== false
  })

  const mediaAutoPause = new MediaAutoPauseController({
    enabled: () => dictationSettings()?.mediaAutoPause === true
  })

  const audioHealth = new AudioHealthMonitor()

  registerDictationAssistIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    voiceInsights
  })

  const readSurrounding = (): SurroundingContext | null => {
    try {
      return deps.readSurrounding?.() ?? null
    } catch {
      return null
    }
  }

  const ports: DictationAssistPorts = {
    mediaAutoPause,
    audioHealth,
    voiceInsights,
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
        voiceInsights: d.voiceInsights
      }
    }
  }

  return { voiceInsights, mediaAutoPause, audioHealth, ports }
}
