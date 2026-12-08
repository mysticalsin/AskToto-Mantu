/** Public surface of the dictation feature (G22). Other modules reach it only through this file. */
export {
  createDictationRuntime,
  type DictationRuntime,
  type DictationRuntimeDeps
} from './dictation-runtime'
export {
  UNSUPPORTED_DICTATION_PORTS,
  type BoundTarget,
  type DictationCaretRect,
  type DictationHostPorts,
  type DictationInsertionPort,
  type DictationInsertionResult,
  type DictationTargetObservation,
  type DictationTargetSource,
  type DictationTargetUnavailable
} from './dictation-ports'
export type {
  DictationCaptureEmpty,
  DictationCaptureFailure,
  DictationCaptureHost,
  DictationCaptureSink
} from './dictation-capture-port'
export {
  adaptChordEvent,
  createHoldDebounceGuard,
  DEFAULT_HOLD_DEBOUNCE_MS,
  isHoldSpaceLockGesture,
  type DictationGestureMode,
  type HoldDebounceGuard,
  type HoldSpaceLockInput
} from './dictation-gesture'
export {
  createDeliveryStrategyMemory,
  DELIVERY_IGNORED_THRESHOLD,
  DELIVERY_MEMORY_MAX_ENTRIES,
  DELIVERY_PROBE_INTERVAL,
  deliveryMemoryKey,
  type DeliveryMemoryEntry,
  type DeliveryOutcome,
  type DeliveryStrategyMemory,
  type DeliveryStrategyMemoryOptions,
  type DeliveryTargetKey
} from './delivery-memory'
export {
  holdStandaloneMicSlot,
  releaseStandaloneMicSlot,
  standaloneSlotReleaseEvent,
  standaloneStopApplies,
  type StandaloneMicSlot
} from './dictation-standalone'
export type { DictationReason, DictationSnapshot, DictationUiState } from './dictation-session'
export {
  createDictationMemory,
  type DictationMemory,
  type DictationMemoryAuditRecord,
  type DictationMemoryDeps,
  type DictationMemorySink
} from './dictation-memory'
export { currentDictationMemory, installDictationMemory } from './dictation-memory-registry'
export {
  currentDictationAssist,
  installDictationAssist,
  type DictationAssistBundle
} from './dictation-assist-registry'
export { decodePcm16Wav, encodePcm16Wav } from './dictation-pcm-wav'
export { onCorrectionLearned, onDictionaryChanged, type LearnedCorrection } from './dictation-dictionary-changed'
export { createMemoryKeyring, type DictationKeyCustody, type MemoryKeyring } from './dictation-memory-crypto'
export {
  MediaAutoPauseController,
  createDefaultMediaCommandRunner,
  type MediaAutoPauseOptions,
  type MediaCommandResult,
  type MediaCommandRunner
} from './media-auto-pause'
export {
  AudioHealthMonitor,
  shouldSwitchAwayFromBuiltInMic,
  type AudioHealthMetrics,
  type AudioHealthOptions,
  type AudioHealthWarning,
  type ClamshellMicDecision
} from './audio-health'
export {
  applySmartInsertionSpacing,
  type SmartSpacingOptions,
  type SurroundingContext
} from './smart-spacing'
export {
  applySurfacePolish,
  classifyAppSurface,
  resolvePolishLevel,
  type AppSurface,
  type FrontmostAppInfo,
  type SurfacePolishOptions
} from './surface-polish'
export {
  parseSelectionCommand,
  transformSelectedText,
  type ParsedSelectionCommand,
  type SelectionLlmRequest,
  type SelectionLocalAction,
  type SelectionTransformParams,
  type SelectionTransformResult
} from './selection-transform'
export {
  expandSmartLinksAndSnippets,
  isSafeSmartLinkUrl,
  type SmartLinksAndSnippetsOptions
} from './smart-links'
export {
  ClipRecoveryStore,
  CLIP_RECOVERY_TTL_MS,
  MAX_RECOVERY_CLIPS,
  type ClipCaptureMeta,
  type ClipRecoveryStoreOptions,
  type RecoverableClip,
  type RecoverableClipStatus,
  type RetranscribeClipOptions,
  type RetranscribeClipResult
} from './clip-recovery'
export {
  VoiceInsightsStore,
  TYPING_BASELINE_WPM,
  computeVoiceInsights,
  countSpokenWords,
  type VoiceInsightBucket,
  type VoiceInsightRecord,
  type VoiceInsightsStoreOptions,
  type VoiceInsightsSummary,
  type VoiceInsightsTelemetrySummary,
  type VoiceInsightTopApp
} from './voice-insights'
export {
  createDictationAssistController,
  type AssistTurnContext,
  type DictationAssistPorts,
  type DictationAssistSettings
} from './dictation-assist-hooks'
