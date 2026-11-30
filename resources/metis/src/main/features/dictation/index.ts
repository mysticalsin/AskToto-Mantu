/** Public surface of the dictation feature (G22). Other modules reach it only through this file. */
export {
  createDictationRuntime,
  type DictationRuntime,
  type DictationRuntimeDeps
} from './dictation-runtime'
export {
  UNSUPPORTED_DICTATION_PORTS,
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
export { adaptChordEvent, type DictationGestureMode } from './dictation-gesture'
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
export { onDictionaryChanged } from './dictation-dictionary-changed'
export { createMemoryKeyring, type DictationKeyCustody, type MemoryKeyring } from './dictation-memory-crypto'
