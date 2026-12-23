/**
 * The latest status of the lean on-device speech backup, published by the orchestrator (`auto-backup.ts`) and read by
 * the ASR resolution layer and command-speech availability (LS-2). Main-process memory only; it carries no content.
 * The backup may be used only when its state is exactly `ready` (verified pack, enabled, and not blocked by policy).
 */
import { backupUsable, type BackupStatus } from './features/components/speech-pack/auto-backup'

export type SpeechBackupAvailability = 'ready' | 'downloading' | 'unavailable'

let current: BackupStatus | null = null
/** No backup to show yet, but one still comes after the engine's own model. Screens follow that model meanwhile. */
let queued = false
const listeners = new Set<() => void>()

export function speechBackupUsable(): boolean {
  return current !== null && backupUsable(current)
}

export function speechBackupQueued(): boolean {
  return queued
}

export function speechBackupStatus(): BackupStatus | null {
  return current ? { ...current } : null
}

/** Ready is usable; queued, waiting, downloading and verifying are on their way; everything else (failed, off, blocked, none) is not. */
export function speechBackupAvailability(): SpeechBackupAvailability {
  if (current === null) return queued ? 'downloading' : 'unavailable'
  if (backupUsable(current)) return 'ready'
  return current.state === 'waiting' || current.state === 'downloading' || current.state === 'verifying'
    ? 'downloading'
    : 'unavailable'
}

export function publishSpeechBackupStatus(status: BackupStatus | null, isQueued = false): void {
  const wasUsable = speechBackupUsable()
  current = status ? { ...status } : null
  queued = status === null && isQueued
  if (wasUsable !== speechBackupUsable()) for (const listener of [...listeners]) listener()
}

/** Called only when usability flips, so a presence cache can refresh without polling every progress tick. */
export function onSpeechBackupUsableChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
