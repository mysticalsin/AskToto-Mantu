import {
  assertCloudOnlyAllowsEngine,
  CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED,
  resolveEnterpriseLiveProfile,
  type EnterpriseLiveProfile
} from '@shared/enterprise-live-profile'
import { shouldUseCloudSttEngine } from '@shared/cloud-stt-provider'
import { ON_DEVICE_FALLBACK_NOTE, RUNTIME_FALLBACK_NOTE } from './listen-notes'
import { ensureWhisperWorkerProfile } from './whisper-profile-admission'
import { hasWhisperSherpaBoot } from './listen-whisper-sherpa'

/** Engines Listen can start with. */
export type ListenStartEngine = 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'cloud'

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
}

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
  parakeetReady: async () => {
    const win = (
      globalThis as unknown as { window?: { toto?: { parakeetStatus?: () => Promise<{ ready: boolean }> } } }
    ).window
    return (await win?.toto?.parakeetStatus?.())?.ready ?? false
  }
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
  deps: StartPreflightDeps = defaultPreflightDeps
): Promise<StartEngineGate & { note: string | null }> {
  const gate = resolveStartEngine(requested, resolveEnterpriseLiveProfile(enterpriseLive ?? {}), cloudSttProvider)
  if (!gate.ok || gate.engine !== 'whisper' || deps.whisperRuntimeAvailable()) return { ...gate, note: null }
  const ready = await deps.parakeetReady().catch(() => false)
  return ready ? { ok: true, engine: 'parakeet', note: RUNTIME_FALLBACK_NOTE } : { ...gate, note: null }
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
    if (!status.ready) {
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
  const keep = current === ON_DEVICE_FALLBACK_NOTE || current === RUNTIME_FALLBACK_NOTE
  return engine === 'whisper' || keep ? (current ?? note) : note
}
