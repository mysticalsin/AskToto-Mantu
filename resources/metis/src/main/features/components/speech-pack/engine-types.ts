/**
 * engine-types.ts: shared speech-pack engine types and constants.
 * Moved unchanged from engine.ts so the engine factory stays under the line cap.
 */
import type { DownloadDeps, DownloadTiming } from './download'
import type { ExtractArchive } from './archive'
import type { SpeechPackComponent, SpeechPackComponentId } from './manifest'
import type { SpeechPackActivationMarker } from './marker'
import type { SpeechPackState, SpeechPackStateEvent } from './state-events'
import type { SpeechPackEvictResult } from '../offload/evict-pack'

export const DISK_HEADROOM_BYTES = 512 * 1024 * 1024
export const EMIT_INTERVAL_MS = 250

export type { SpeechPackState } from './state-events'

export type ActivationStep =
  | 'staged-verified'
  | 'self-tested'
  | 'old-moved-aside'
  | 'renamed'
  | 'marker-tmp-written'
  | 'marker-written'
  | 'ready-check'

export interface SpeechPackEngineOptions {
  rootDir: string
  /** The pinned en.wav the self-test decodes. */
  fixtureWavPath: string
  /** Length and digest `fixtureWavPath` must match; defaults to SELF_TEST_FIXTURE. */
  fixture?: { readonly bytes: number; readonly sha256: string }
  /** Decodes the wav with the staged pack and returns the text. Must not log or persist it. */
  selfTest: (input: {
    componentId: SpeechPackComponentId
    packDir: string
    wavPath: string
    signal: AbortSignal
  }) => Promise<string>
  components?: readonly SpeechPackComponent[]
  /** Required for archive-sourced components. */
  extractArchive?: ExtractArchive
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  timing?: Partial<DownloadTiming>
  /** Test seam: opens the partial download file, so a test can fail a write the way a full disk would. */
  openFile?: DownloadDeps['openFile']
  freeBytes?: (path: string) => number | Promise<number>
  emitIntervalMs?: number
  /** Test seam: called after each activation step, so a test can stop the process there. */
  onActivationStep?: (step: ActivationStep) => void | Promise<void>
  /** Called once the operation has either committed or completed its rollback path. */
  onTransactionSettled?: (componentId: SpeechPackComponentId, transaction: symbol) => void
  /** Rechecked between streamed chunks to stop after a consent or local-policy change. */
  authorizeTransfer?: (componentId: SpeechPackComponentId) => boolean
  /** Forced trust refresh at the reviewed activation boundary; status and chunk polls never call this. */
  authorizeActivation?: (componentId: SpeechPackComponentId) => boolean | Promise<boolean>
  /** Trust refresh for rollback-only renames that restore the previously active verified generation. */
  authorizeRollback?: (
    componentId: SpeechPackComponentId,
    marker: Pick<SpeechPackActivationMarker, 'version' | 'manifestIdentity'> | null,
    transaction: symbol
  ) => boolean | Promise<boolean>
  /** Synchronous identity/policy fence run immediately before a rollback rename. */
  authorizeRollbackCurrent?: (
    componentId: SpeechPackComponentId,
    marker: Pick<SpeechPackActivationMarker, 'version' | 'manifestIdentity'> | null,
    transaction: symbol
  ) => boolean
  /** Distinguishes an in-process pause/resume from stale partial data left by a prior launch. */
  resumeScope?: string
}

export interface SpeechPackEngine {
  /** Adopt only directories with an existing valid activation marker; never activate at startup. */
  initialise(): Promise<void>
  getState(id: SpeechPackComponentId): SpeechPackState
  states(): Record<SpeechPackComponentId, SpeechPackState>
  subscribe(listener: (event: SpeechPackStateEvent) => void): () => void
  /** Queue installs; `selected` (the engine chosen for this machine) goes first. */
  enqueue(ids: readonly SpeechPackComponentId[], selected?: SpeechPackComponentId, transaction?: symbol): void
  /** Force a fresh staged transfer, hash verification and isolated self-test before promotion. */
  repair(id: SpeechPackComponentId, transaction?: symbol): void
  pause(id: SpeechPackComponentId): void
  cancel(id: SpeechPackComponentId): void
  /** Resolves when nothing is queued or running. */
  whenIdle(): Promise<void>
  /** Offload (G87): delete one component's files; refuses while it is queued or running. See evict-pack.ts. */
  evict(id: SpeechPackComponentId): Promise<SpeechPackEvictResult>
}

/** The activation seam models process death, where JavaScript rollback code cannot run. */
export class SimulatedActivationProcessStop extends Error {}
