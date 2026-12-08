/**
 * Resonant session integration hooks (R8, R9, R11, R12, R14, R15, R16).
 *
 * Bundles optional injected ports for `DictationSession` so session logic stays concise (< 800 lines, FF-04)
 * and 100% backward-compatible when resonant ports are omitted. Every hook is fail-open and never throws.
 */
import type { DictationPolishLevels, SmartLinkRule, VoiceSnippetRule } from '@shared/dictation-options'
import type { DictationTarget } from '../desktop-contract'
import type { AudioHealthMetrics, AudioHealthMonitor } from './audio-health'
import type { ClipRecoveryStore } from './clip-recovery'
import type { DictationPipelineOptions } from './dictation-pipeline'
import type { MediaAutoPauseController } from './media-auto-pause'
import type { SurroundingContext } from './smart-spacing'
import { classifyAppSurface, type AppSurface } from './surface-polish'
import { countSpokenWords, type VoiceInsightsStore } from './voice-insights'

export interface DictationResonantSettings {
  readonly mediaAutoPause?: boolean
  readonly audioHealthAlerts?: boolean
  readonly smartSpacing?: boolean
  readonly polishLevels?: Partial<DictationPolishLevels>
  readonly emailSignOff?: string
  readonly smartLinks?: readonly SmartLinkRule[]
  readonly voiceSnippets?: readonly VoiceSnippetRule[]
  readonly clipRecovery?: boolean
  readonly voiceInsights?: boolean
}

export interface DictationResonantPorts {
  readonly mediaAutoPause?: Pick<MediaAutoPauseController, 'pauseIfPlaying' | 'resumeIfPaused'>
  readonly audioHealth?: Pick<AudioHealthMonitor, 'analyzeFrame' | 'reset'>
  readonly onAudioHealth?: (metrics: AudioHealthMetrics) => void
  readonly voiceInsights?: Pick<VoiceInsightsStore, 'recordUtterance'>
  readonly clipRecovery?: Pick<ClipRecoveryStore, 'beginCapture' | 'completeCapture'>
  readonly readTurnAudio?: () => Uint8Array | undefined
  readonly readSurrounding?: () => SurroundingContext | null
  readonly readSettings?: () => DictationResonantSettings | undefined
}

export interface ResonantTurnContext {
  readonly turnId: string
  readonly startedAtMs: number
  readonly language?: string
  readonly appId: string
  readonly appSurface: AppSurface
}

export function createResonantTurnContext(
  turnId: string,
  startedAtMs: number,
  target: DictationTarget,
  language?: string
): ResonantTurnContext {
  const appId = target.appId || ''
  return {
    turnId,
    startedAtMs,
    language,
    appId,
    appSurface: classifyAppSurface({ bundleId: appId, processName: appId })
  }
}

export function resonantOnListening(ports: DictationResonantPorts | undefined, ctx: ResonantTurnContext): void {
  if (!ports) return
  try {
    ports.audioHealth?.reset()
  } catch {
    /* fail-open */
  }
  const cfg = safeSettings(ports)
  if (cfg?.mediaAutoPause === true && ports.mediaAutoPause) {
    void ports.mediaAutoPause.pauseIfPlaying().catch(() => undefined)
  }
  if (cfg?.clipRecovery !== false && ports.clipRecovery) {
    void ports.clipRecovery
      .beginCapture(ctx.turnId, { language: ctx.language, appName: ctx.appId })
      .catch(() => undefined)
  }
}

export function resonantOnAudioFrame(
  ports: DictationResonantPorts | undefined,
  samples: Float32Array
): AudioHealthMetrics | null {
  if (!ports?.audioHealth) return null
  const cfg = safeSettings(ports)
  if (cfg?.audioHealthAlerts === false) return null
  try {
    const metrics = ports.audioHealth.analyzeFrame(samples)
    ports.onAudioHealth?.(metrics)
    return metrics
  } catch {
    return null
  }
}

export function resonantPipelineOptions(
  ports: DictationResonantPorts | undefined,
  ctx: ResonantTurnContext | null
): Partial<DictationPipelineOptions> {
  if (!ports) return {}
  const cfg = safeSettings(ports)
  let surrounding: SurroundingContext | undefined
  if (cfg?.smartSpacing !== false && ports.readSurrounding) {
    try {
      const read = ports.readSurrounding()
      if (read) surrounding = read
    } catch {
      /* fail-open */
    }
  }
  return {
    ...(ctx && (cfg?.polishLevels || cfg?.emailSignOff) ? { surface: ctx.appSurface } : {}),
    ...(cfg?.polishLevels ? { polishLevels: cfg.polishLevels } : {}),
    ...(cfg?.emailSignOff ? { emailSignOff: cfg.emailSignOff } : {}),
    ...(cfg?.smartLinks?.length ? { smartLinks: cfg.smartLinks } : {}),
    ...(cfg?.voiceSnippets?.length ? { voiceSnippets: cfg.voiceSnippets } : {}),
    ...(surrounding ? { surrounding, smartSpacing: cfg?.smartSpacing ?? true } : {})
  }
}

export function resonantOnDelivered(
  ports: DictationResonantPorts | undefined,
  ctx: ResonantTurnContext | null,
  text: string,
  nowMs: number
): void {
  if (!ports || !ctx) return
  const cfg = safeSettings(ports)
  const durationMs = Math.max(0, nowMs - ctx.startedAtMs)
  if (cfg?.clipRecovery !== false && ports.clipRecovery) {
    let audioBuffer: Uint8Array | undefined
    try {
      const wav = ports.readTurnAudio?.()
      if (wav && wav.byteLength > 0) audioBuffer = wav
    } catch {
      /* fail-open */
    }
    void ports.clipRecovery
      .completeCapture(ctx.turnId, {
        transcript: text,
        durationMs,
        ...(audioBuffer ? { audioBuffer } : {})
      })
      .catch(() => undefined)
  }
  if (cfg?.voiceInsights !== false && ports.voiceInsights) {
    const words = countSpokenWords(text)
    if (words > 0) {
      void ports.voiceInsights
        .recordUtterance({
          ts: nowMs,
          words,
          durationMs,
          appSurface: ctx.appSurface,
          appName: ctx.appId || 'Other'
        })
        .catch(() => undefined)
    }
  }
}

export function resonantOnTurnEnded(ports: DictationResonantPorts | undefined): void {
  if (!ports?.mediaAutoPause) return
  void ports.mediaAutoPause.resumeIfPaused().catch(() => undefined)
}

function safeSettings(ports: DictationResonantPorts): DictationResonantSettings | undefined {
  try {
    return ports.readSettings?.()
  } catch {
    return undefined
  }
}
