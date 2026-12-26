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
export {
  CHUNK_SAMPLES,
  DEFAULT_MAX_FINITE_PEAK,
  MAX_QUEUE_SAMPLES,
  MIN_SPECULATIVE_SAMPLES,
  SPECULATIVE_SAMPLE_RATE,
  SpeculativeStreamCoordinator,
  TAIL_RESERVE_SAMPLES,
  hasValidFinitePeak,
  sha256Float32Prefix,
  type SpeculativeDecoder,
  type SpeculativeFallbackReason,
  type SpeculativeFinishResult,
  type SpeculativeStreamOptions
} from './speculative-stream'
export {
  INITIAL_PREVIEW_DELAY_MS,
  LivePreviewTranscript,
  MIN_PREVIEW_DELAY_MS,
  PREVIEW_DUTY_MULTIPLIER,
  PREVIEW_WINDOW_SAMPLES,
  computeNextPreviewDelayMs,
  groupSubwordTokens,
  type LivePreviewSnapshot,
  type PreviewToken,
  type PreviewWord
} from './live-preview-transcript'
export {
  DEFAULT_ANNOTATION_GAP_SEC,
  DEFAULT_PARAGRAPH_GAP_SEC,
  DEFAULT_SENTENCE_GAP_SEC,
  PauseSegmenter,
  VAD_FRAME_SIZE,
  VAD_HOP_SIZE,
  VAD_NOISE_MULTIPLIER,
  VAD_SAMPLE_RATE,
  analyzePreAsrSpeechGate,
  annotateShortPauses,
  applyPauseSegmentation,
  shouldRecoverMissingSegments,
  type MissingSegmentRecoveryInput,
  type PauseAnnotationOptions,
  type PauseSegmentOptions,
  type PreAsrSpeechGateOptions,
  type PreAsrSpeechGateResult,
  type VadSpeechSegment,
  type WordTiming
} from './pause-segmenter'
export {
  repairCollapsedRuns,
  repairFragmentedWords,
  repairSeamCasing
} from './asr-seam-repair'
export {
  ContactsNameIndex,
  MAX_CONTACTS_NAME_ENTRIES,
  applySmartAutoLists,
  createContactsNameIndex,
  type ContactsNameIndexOptions
} from './smart-lists'
