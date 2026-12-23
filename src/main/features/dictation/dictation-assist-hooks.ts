/**
 * Dictation assist session integration hooks (R8, R9, R11, R12, R14, R15, R16).
 *
 * Bundles optional injected ports for `DictationSession` so session logic stays concise (< 800 lines, FF-04)
 * and 100% backward-compatible when assist ports are omitted. Every hook is fail-open and never throws.
 */
import type { DictationPolishLevels, SmartLinkRule, VoiceSnippetRule } from '@shared/dictation-options'
import type { DictationTarget } from '../desktop-contract'
import type { AudioHealthMetrics, AudioHealthMonitor } from './audio-health'
import type { ClipRecoveryStore } from './clip-recovery'
import type { DictationPipelineOptions } from './dictation-pipeline'
import type { BoundTarget } from './dictation-ports'
import type { MediaAutoPauseController } from './media-auto-pause'
import type { ContactsNameIndex } from './smart-lists'
import type { SurroundingContext } from './smart-spacing'
import { classifyAppSurface, type AppSurface } from './surface-polish'
import { countSpokenWords, type VoiceInsightsStore } from './voice-insights'

export interface DictationAssistSettings {
  readonly mediaAutoPause?: boolean
  readonly audioHealthAlerts?: boolean
  readonly smartSpacing?: boolean
  readonly polishLevels?: Partial<DictationPolishLevels>
  readonly emailSignOff?: string
  readonly smartLinks?: readonly SmartLinkRule[]
  readonly voiceSnippets?: readonly VoiceSnippetRule[]
  readonly clipRecovery?: boolean
  readonly voiceInsights?: boolean
  readonly autoLists?: boolean
}

export interface DictationAssistPorts {
  readonly mediaAutoPause?: Pick<MediaAutoPauseController, 'pauseIfPlaying' | 'resumeIfPaused'>
  readonly audioHealth?: Pick<AudioHealthMonitor, 'analyzeFrame' | 'reset'>
  readonly onAudioHealth?: (metrics: AudioHealthMetrics) => void
  readonly voiceInsights?: Pick<VoiceInsightsStore, 'recordUtterance'>
  readonly clipRecovery?: Pick<ClipRecoveryStore, 'beginCapture' | 'completeCapture'>
  readonly contactsIndex?: Pick<ContactsNameIndex, 'list'>
  readonly readTurnAudio?: () => Uint8Array | undefined
  readonly readSurrounding?: () => SurroundingContext | null
  readonly readSettings?: () => DictationAssistSettings | undefined
}

export interface AssistTurnContext {
  readonly turnId: string
  readonly startedAtMs: number
  readonly language?: string
  readonly appId: string
  readonly appSurface: AppSurface
  readonly surrounding?: SurroundingContext | null
}

export function createAssistTurnContext(
  turnId: string,
  startedAtMs: number,
  target: DictationTarget,
  language?: string,
  seen?: Pick<BoundTarget, 'surrounding' | 'windowTitle'>
): AssistTurnContext {
  const appId = target.appId || ''
  return {
    turnId,
    startedAtMs,
    language,
    appId,
    appSurface: classifyAppSurface({ bundleId: appId, processName: appId, windowTitle: seen?.windowTitle }),
    ...(seen?.surrounding ? { surrounding: seen.surrounding } : {})
  }
}

export function assistOnListening(ports: DictationAssistPorts | undefined, ctx: AssistTurnContext): void {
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

export function assistOnAudioFrame(
  ports: DictationAssistPorts | undefined,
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

export function assistPipelineOptions(
  ports: DictationAssistPorts | undefined,
  ctx: AssistTurnContext | null
): Partial<DictationPipelineOptions> {
  if (!ports && !ctx?.surrounding) return {}
  const cfg = ports ? safeSettings(ports) : undefined
  let surrounding: SurroundingContext | undefined
  if (cfg?.smartSpacing !== false) {
    if (ports?.readSurrounding) {
      try {
        const read = ports.readSurrounding()
        if (read) surrounding = read
      } catch {
        /* fail-open */
      }
    }
    if (!surrounding && ctx?.surrounding) surrounding = ctx.surrounding
  }
  const effectiveLevel =
    ctx && cfg?.polishLevels
      ? ctx.appSurface === 'code' || ctx.appSurface === 'terminal'
        ? cfg.polishLevels.code
        : ctx.appSurface === 'chat'
          ? cfg.polishLevels.chat
          : ctx.appSurface === 'email'
            ? cfg.polishLevels.email
            : cfg.polishLevels.default
      : 'clean'
  const enableSmartWriting = effectiveLevel !== 'verbatim'
  const enableAutoListsAndSeams = enableSmartWriting && cfg?.autoLists !== false
  let visibleNames: readonly string[] | undefined
  if (ports?.contactsIndex) {
    try {
      const names = ports.contactsIndex.list(6)
      if (names.length > 0) visibleNames = names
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
    ...(visibleNames ? { visibleNames } : {}),
    ...(surrounding ? { surrounding, smartSpacing: cfg?.smartSpacing ?? true } : {}),
    ...(enableSmartWriting
      ? {
          spokenCommands: true,
          selfCorrections: true,
          questionInference: true,
          numberStyling: true
        }
      : {}),
    ...(enableAutoListsAndSeams
      ? {
          autoLists: true,
          seamRepair: true
        }
      : {})
  }
}

export function assistOnDelivered(
  ports: DictationAssistPorts | undefined,
  ctx: AssistTurnContext | null,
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

export function assistOnTurnEnded(ports: DictationAssistPorts | undefined): void {
  if (!ports?.mediaAutoPause) return
  void ports.mediaAutoPause.resumeIfPaused().catch(() => undefined)
}

export function createDictationAssistController(ports: DictationAssistPorts | undefined) {
  return {
    createContext: createAssistTurnContext,
    onListening: (ctx: AssistTurnContext) => assistOnListening(ports, ctx),
    onAudioFrame: (samples: Float32Array) => assistOnAudioFrame(ports, samples),
    pipelineOptions: (ctx: AssistTurnContext | null) => assistPipelineOptions(ports, ctx),
    onDelivered: (ctx: AssistTurnContext | null, text: string, nowMs: number) =>
      assistOnDelivered(ports, ctx, text, nowMs),
    onTurnEnded: () => assistOnTurnEnded(ports)
  }
}

function safeSettings(ports: DictationAssistPorts): DictationAssistSettings | undefined {
  try {
    return ports.readSettings?.()
  } catch {
    return undefined
  }
}
