/**
 * Process-wide registry for the Resonant dictation bundle (R8, R9, R15, R16), mirroring
 * `dictation-memory-registry.ts`. Installed by `owner-session-wiring.ts` once the owner session
 * is wired and resolved lazily by `dictation-runtime.ts` on every turn.
 */
import type { AudioHealthMonitor } from './audio-health'
import type { ClipRecoveryStore } from './clip-recovery'
import type { DictationResonantPorts } from './dictation-resonant-hooks'
import type { MediaAutoPauseController } from './media-auto-pause'
import type { VoiceInsightsStore } from './voice-insights'

export interface DictationResonantBundle {
  readonly clipRecovery: ClipRecoveryStore
  readonly voiceInsights: VoiceInsightsStore
  readonly mediaAutoPause: MediaAutoPauseController
  readonly audioHealth: AudioHealthMonitor
  readonly ports: DictationResonantPorts
}

let installed: DictationResonantBundle | null = null

export function installDictationResonant(bundle: DictationResonantBundle | null): void {
  installed = bundle
}

export function currentDictationResonant(): DictationResonantBundle | null {
  return installed
}
