/**
 * Process-wide registry for the dictation assist bundle (R8, R9, R15, R16), mirroring
 * `dictation-memory-registry.ts`. Installed by `owner-session-wiring.ts` once the owner session
 * is wired and resolved lazily by `dictation-runtime.ts` on every turn.
 */
import type { AudioHealthMonitor } from './audio-health'
import type { ClipRecoveryStore } from './clip-recovery'
import type { DictationAssistPorts } from './dictation-assist-hooks'
import type { MediaAutoPauseController } from './media-auto-pause'
import type { VoiceInsightsStore } from './voice-insights'

export interface DictationAssistBundle {
  readonly clipRecovery: ClipRecoveryStore
  readonly voiceInsights: VoiceInsightsStore
  readonly mediaAutoPause: MediaAutoPauseController
  readonly audioHealth: AudioHealthMonitor
  readonly ports: DictationAssistPorts
}

let installed: DictationAssistBundle | null = null

export function installDictationAssist(bundle: DictationAssistBundle | null): void {
  installed = bundle
}

export function currentDictationAssist(): DictationAssistBundle | null {
  return installed
}
