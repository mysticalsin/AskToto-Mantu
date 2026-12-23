import type { SpeechPackSnapshot } from '@shared/speech-pack'
import type { DownloadTiming } from './download'
import type { createSpeechPackEngine, SpeechPackEngine } from './engine'
import type { SpeechPackComponent } from './manifest'
import type { LocalModelFacts, OptionalComponentId } from './optional-components'
import type { PackageRuntimeContract } from './package-contract'

/** What the app hands to the speech pack service at startup. */
export interface SpeechPackServiceOptions {
  resourcesRoot: string
  packaged: boolean
  rootDir: string
  selectedEngine: () => 'whisper' | 'parakeet' | 'apple'
  /** Stable opaque identity of the selected engine setting, including away-and-back transitions. */
  selectionIdentity?: () => string
  policyAllowsTransfer: () => boolean
  /** Stable opaque identity for the effective policy; changes invalidate a reviewed plan. */
  policyIdentity?: () => string
  /** Force current managed/admin trust only at explicit admission and activation boundaries. */
  refreshAuthority?: () => boolean | Promise<boolean>
  /** Fresh trust read for restoration-only renames after an interrupted/revoked activation. */
  refreshRollbackAuthority?: () => boolean | Promise<boolean>
  /** Synchronous published identity/policy fence after the rollback trust read. */
  rollbackAuthorityCurrent?: () => boolean
  /** Live authoritative capture state; a throwing getter fails closed. */
  captureActive?: () => boolean
  /** Stable capture epoch identity, including a capture that starts and ends between status polls. */
  captureIdentity?: () => string
  featureEnabled?: () => boolean
  fixtureWavPath: string
  createEngine?: (options: Parameters<typeof createSpeechPackEngine>[0]) => SpeechPackEngine
  components?: readonly SpeechPackComponent[]
  /** Loaded once at the explicit app startup boundary; immutable for this app process. */
  packageRuntimeContract?: () => Promise<PackageRuntimeContract>
  /** Full/development packages keep the established bundled runtime path; lean needs an activated runtime pack. */
  engineRuntimeReady?: (engine: 'whisper' | 'parakeet' | 'apple') => boolean | Promise<boolean>
  /** Existing packaged model readiness, separate from a userData speech-pack activation. */
  engineModelReady?: (engine: 'whisper' | 'parakeet' | 'apple') => boolean | Promise<boolean>
  shutdownTimeoutMs?: number
  /** Local LLM registry and runtime facts for the optional-component status (G87); a throw reads as unknown. */
  localModelFacts?: () => LocalModelFacts | undefined
  /** Optional components whose models are on disk outside the speech packs; a throw reads as none. */
  modelsOnDisk?: () => Promise<ReadonlySet<OptionalComponentId>>
  /** Whether the egress policy admits a host; the lean auto-backup refuses when this is absent (fail closed). */
  hostAllowed?: (host: string) => boolean
  /** Download timing for this service's engine, for example the lean backup's byte-rate cap. */
  engineTiming?: Partial<DownloadTiming>
  /** The lean auto-backup's current status for the snapshot; absent when there is no backup. */
  backupStatus?: () => SpeechPackSnapshot['backup'] | null
}
