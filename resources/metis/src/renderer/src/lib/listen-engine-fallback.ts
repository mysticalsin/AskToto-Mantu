import {
  assertCloudOnlyAllowsEngine,
  CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED,
  resolveEnterpriseLiveProfile,
  type EnterpriseLiveProfile
} from '@shared/enterprise-live-profile'
import { shouldUseCloudSttEngine } from '@shared/cloud-stt-provider'
import { SPEECH_FILES_MESSAGE, SPEECH_FILES_RETRY_EVENT, bundleFailureUserMessage } from '@shared/bundle-response'
import { ON_DEVICE_FALLBACK_NOTE } from './listen-notes'

/** Engines Listen can start with. */
export type ListenStartEngine = 'whisper' | 'parakeet' | 'apple' | 'cloud'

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

type SpeechFilesState = {
  error: string | null
  loading: boolean
  loadingPct: number | null
  ready: boolean
}

/**
 * A speech-file fetch failure stays on screen with Retry. It does not fall through to Whisper, which
 * left the model row at Loading 0%. Retry runs the same load again.
 */
export function holdSpeechFiles<S extends SpeechFilesState>(
  failed: Error,
  ctx: {
    setState: (update: (state: S) => S) => void
    isOpen: () => boolean
    bridge: Parameters<typeof loadParakeet>[0]
    onReady: () => void
  }
): boolean {
  if (bundleFailureUserMessage(failed) !== SPEECH_FILES_MESSAGE) return false
  const onRetry = (): void => {
    window.removeEventListener(SPEECH_FILES_RETRY_EVENT, onRetry)
    ctx.setState((state) => ({ ...state, loading: true, loadingPct: null, error: null }))
    void loadParakeet(ctx.bridge, ctx.isOpen, (pct) =>
      ctx.setState((state) => ({ ...state, loadingPct: pct > 0 ? pct : null }))
    ).then((again) => {
      if (again === 'closed') return
      if (again === 'ready') {
        ctx.onReady()
        return
      }
      holdSpeechFiles(again.failed, ctx)
    })
  }
  ctx.setState((state) => ({
    ...state,
    loading: false,
    loadingPct: null,
    ready: false,
    error: SPEECH_FILES_MESSAGE
  }))
  window.addEventListener(SPEECH_FILES_RETRY_EVENT, onRetry)
  return true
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
  return engine === 'whisper' || current === ON_DEVICE_FALLBACK_NOTE ? (current ?? note) : note
}
