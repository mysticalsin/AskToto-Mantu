import type { SpeechPackProgress } from '@shared/speech-pack'
import type { SpeechPackState } from './engine'
import type { SpeechPackComponentId } from './manifest'
import type { AutoBackupAdmitRequest, AutoBackupAdmitResult } from './service-auto-backup'
import type { SpeechBackupStateStore } from './speech-backup-state'

/** Types and ports of the automatic speech backup (LS-2); the logic is in auto-backup.ts. */
export type BackupState =
  | 'not-applicable'
  | 'waiting'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'retrying'
  | 'failed'
  | 'needs-space'
  | 'blocked-by-policy'
  | 'off'
export interface BackupStatus {
  state: BackupState
  bytesDone: number
  bytesTotal: number
  nextAttemptAt: number | null
  requiredBytes?: number
  freeBytes?: number
}
export type BackupBlockReason = 'policy' | 'egress' | 'cloud-only'
export type BackupAction = 'backup-disable' | 'backup-enable' | 'backup-retry'
export type BackupActionResult = { ok: true } | { ok: false; reason: 'policy-blocked' | 'unavailable' }
export type BackupAuditEvent =
  `speech.backup.${'started' | 'ready' | 'failed' | 'interrupted' | 'blocked' | 'disabled_by_user'}`

export interface AutoBackupPorts {
  componentId: SpeechPackComponentId
  manifestIdentity: string
  bytesTotal: number
  store: SpeechBackupStateStore
  /** One-shot timer (`armOnce`); returns its cancel. */
  arm: (ms: number, fn: () => void) => () => void
  now: () => number
  random: () => number
  newScope?: () => string
  /** Cheap and synchronous: why no download may happen right now (policy, egress allowlist, CLOUD_ONLY), or null. */
  blockReason: () => BackupBlockReason | null
  captureActive: () => boolean
  /** True when this download would be a second speech model on this PC (see `speechBackupIsSecondModel`). */
  secondModel?: () => boolean
  /** Whether the PC's own model can take over from cloud speech in place of the backup that is not downloaded. */
  standInReady?: () => Promise<boolean>
  /** True while the selected engine's own model is still to arrive on a PC that takes one download at a time. */
  engineModelPending?: () => Promise<boolean>
  /** The cheap half of `engineModelPending` (settings and hardware only), read on the 1 s authority poll. */
  holdsForEngine?: () => boolean
  admit: (request: AutoBackupAdmitRequest) => Promise<AutoBackupAdmitResult>
  engineState: () => SpeechPackState
  isReady: () => Promise<boolean>
  freeBytes: () => Promise<number>
  /** Cancels any transfer and removes the partial download (never the verified pack). */
  discardPartial: () => Promise<void>
  subscribe: (listener: (progress: SpeechPackProgress) => void) => () => void
  /** Told of every status change (the ASR layer and settings read it); never throws into the orchestrator. */
  onStatus?: (status: BackupStatus) => void
  /** Told instead of `onStatus` while there is no backup to show. `queued`: it still comes, after the engine's model. */
  onDeferred?: (queued: boolean) => void
  audit: (event: BackupAuditEvent, detail: Record<string, unknown>) => void
}
