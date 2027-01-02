import {
  assertCloudOnlyAllowsEngine,
  CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED,
  resolveEnterpriseLiveProfile,
  type EnterpriseLiveProfile
} from '@shared/enterprise-live-profile'
import { shouldUseCloudSttEngine } from '@shared/cloud-stt-provider'
import { parakeetCoversLanguage } from '@shared/parakeet-languages'
import { ON_DEVICE_FALLBACK_NOTE, RUNTIME_FALLBACK_NOTE } from './listen-notes'
import { ensureWhisperWorkerProfile } from './whisper-profile-admission'
import { hasWhisperSherpaBoot } from './listen-whisper-sherpa'
import { holdFeedsUntil } from './listen-parakeet-window'
import { readTinyAsrCard, tinyAsrOnDisk } from './listen-tinyasr'
import { MODEL_FALLBACK_NOTE } from './listen-admitted-queue'

/** Engines Listen can start with. */
export type ListenStartEngine = 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud'

export type StartEngineGate =
  | { ok: true; engine: ListenStartEngine }
  | { ok: false; engine: ListenStartEngine; error: string }

/**
 * Start-time engine resolution under the enterprise-live profile. A managed cloud profile prefers the cloud adapter
 * over the local engines; CLOUD_ONLY refuses a local engine with an honest error and never falls through to another.
 */
export function resolveStartEngine(
  requested: ListenStartEngine,
  profile: EnterpriseLiveProfile,
  cloudSttProvider: Parameters<typeof shouldUseCloudSttEngine>[1]
): StartEngineGate {
  const engine = requested !== 'cloud' && shouldUseCloudSttEngine(profile, cloudSttProvider) ? 'cloud' : requested
  const gate = assertCloudOnlyAllowsEngine(profile, engine)
  return gate.ok ? { ok: true, engine } : { ok: false, engine, error: gate.error || CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED }
}

interface StartPreflightDeps {
  whisperRuntimeAvailable(): boolean
  parakeetReady(): Promise<boolean>
  /** False only when the preferred engine's model is known to be absent. */
  modelReady?(engine: 'whisper' | 'cohere' | 'tinyasr'): Promise<boolean>
  /** Whether the on-device backup understands the pinned speech language. */
  parakeetCovers?(language: string): Promise<boolean>
}

export { MODEL_FALLBACK_NOTE }

type PreflightBridge = {
  parakeetStatus?: () => Promise<{ ready: boolean }>
  whisperTierState?: () => Promise<{ ready?: boolean; cohere?: { ready?: boolean } }>
}
const preflightBridge = (): PreflightBridge | undefined =>
  (globalThis as unknown as { window?: { toto?: PreflightBridge } }).window?.toto

const defaultPreflightDeps: StartPreflightDeps = {
  whisperRuntimeAvailable: () => {
    if (hasWhisperSherpaBoot()) return true
    try {
      ensureWhisperWorkerProfile()
      return true
    } catch {
      return false
    }
  },
  parakeetReady: async () => (await preflightBridge()?.parakeetStatus?.())?.ready ?? false,
  modelReady: async (engine) => {
    // Without the sherpa boot the web worker may run a bundled Whisper the tier state does not list.
    if (engine === 'whisper' && !hasWhisperSherpaBoot()) return true
    if (engine === 'tinyasr') {
      const card = await readTinyAsrCard()
      return !card || tinyAsrOnDisk(card)
    }
    const state = await preflightBridge()?.whisperTierState?.()
    return (engine === 'cohere' ? state?.cohere?.ready : state?.ready) !== false
  },
  parakeetCovers: async (language) => parakeetCoversLanguage(language)
}

/**
 * resolveStartEngine plus a preflight that runs before Listen arms any capture: when the selected offline engine's
 * runtime is not part of this install, switch to the on-device engine if its model is ready and say so in one plain
 * `note`. If that engine is not ready (or cannot be checked) the requested engine is kept and the start fails closed.
 */
export async function gateStartEngine(
  requested: ListenStartEngine,
  enterpriseLive: Parameters<typeof resolveEnterpriseLiveProfile>[0] | undefined,
  cloudSttProvider: Parameters<typeof shouldUseCloudSttEngine>[1],
  deps: StartPreflightDeps = defaultPreflightDeps,
  language = 'auto'
): Promise<StartEngineGate & { note: string | null }> {
  const gate = resolveStartEngine(requested, resolveEnterpriseLiveProfile(enterpriseLive ?? {}), cloudSttProvider)
  const kept = { ...gate, note: null }
  if (!gate.ok || (gate.engine !== 'whisper' && gate.engine !== 'cohere' && gate.engine !== 'tinyasr')) return kept
  let note = RUNTIME_FALLBACK_NOTE
  if (gate.engine !== 'whisper' || deps.whisperRuntimeAvailable()) {
    // Listen starts with a ready model rather than waiting for the preferred one to download.
    const usable = (await deps.modelReady?.(gate.engine).catch(() => true)) ?? true
    if (usable || !((await deps.parakeetCovers?.(language).catch(() => false)) ?? true)) return kept
    note = MODEL_FALLBACK_NOTE
  }
  const ready = await deps.parakeetReady().catch(() => false)
  return ready ? { ok: true, engine: 'parakeet', note } : kept
}

/** Whether a failing local engine may switch to local Whisper for the rest of the session. */
export function whisperFallbackGate(
  enterpriseLive: Parameters<typeof resolveEnterpriseLiveProfile>[0] | null | undefined
): { ok: true } | { ok: false; error: string } {
  const gate = assertCloudOnlyAllowsEngine(resolveEnterpriseLiveProfile(enterpriseLive ?? {}), 'whisper')
  return gate.ok ? { ok: true } : { ok: false, error: gate.error || CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED }
}

/** What a failed Parakeet load carries back to the caller that decides whether Whisper may take over. */
export type ParakeetLoad = 'ready' | 'closed' | { failed: Error }

/**
 * Loads the on-device Parakeet engine for the open capture: status, then a model fetch with progress when it is not
 * ready. 'closed' means the capture ended while it loaded, so the caller does nothing more. Shared by a Parakeet start
 * and by the cloud-to-on-device switch, so both load it exactly the same way.
 */
export async function loadParakeet(
  bridge: {
    parakeetStatus(): Promise<{ ready: boolean }>
    parakeetEnsure(): Promise<{ ok?: boolean; error?: string } | undefined>
    onParakeetProgress(callback: (pct: number) => void): () => void
  },
  isOpen: () => boolean,
  onProgress: (pct: number) => void
): Promise<ParakeetLoad> {
  try {
    const status = await bridge.parakeetStatus()
    if (!isOpen()) return 'closed'
    if (status.ready) {
      // Ready on disk is not loaded. Load it now, while the first sentence is still being spoken.
      holdFeedsUntil(Promise.resolve().then(() => bridge.parakeetEnsure()))
    } else {
      const off = bridge.onParakeetProgress(onProgress)
      try {
        const ensured = await bridge.parakeetEnsure()
        if (!ensured?.ok) throw new Error(ensured?.error || 'parakeet model unavailable')
      } finally {
        off()
      }
    }
    return isOpen() ? 'ready' : 'closed'
  } catch (error) {
    return isOpen() ? { failed: error instanceof Error ? error : new Error(String(error)) } : 'closed'
  }
}

/**
 * The live note after the capture came up. Whisper keeps whatever note a failing load already showed. A meeting that began
 * on the on-device backup because cloud speech was unavailable (`startedOnDevice`) shows that note, and a switch made
 * earlier is never wiped by the (usually empty) missing-side note. Everything else takes the new note.
 */
export function noteAfterCapture(
  engine: string,
  current: string | null,
  note: string | null,
  startedOnDevice = false
): string | null {
  if (startedOnDevice) return current ?? ON_DEVICE_FALLBACK_NOTE
  // The last meeting's loss report ('Last meeting: ...') is kept like a start note.
  const keep =
    !!current?.startsWith('Last meeting: ') ||
    [ON_DEVICE_FALLBACK_NOTE, RUNTIME_FALLBACK_NOTE, MODEL_FALLBACK_NOTE].includes(current ?? '')
  return engine === 'whisper' || keep ? (current ?? note) : note
}
