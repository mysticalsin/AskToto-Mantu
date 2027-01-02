/**
 * IPC handlers for hardware-aware offline Whisper tiers (sherpa-onnx).
 * Kept separate from src/main/ipc/asr-feed-ipc.ts to preserve exact handler ordering contracts.
 */
import { voiceNamesAfterStop } from '../speaker-after-stop'
import { wordsUnlessCancelled } from '../parakeet-cancelled'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { assertCloudOnlyAllowsEngine, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { IPC } from '@shared/ipc'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { isSessionSpeakerLabel, systemSpeakerFeed } from '@shared/speaker-names'
import type { CohereDeviceState } from '@shared/cohere-device-tier'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import type { VoxtralDeviceState } from '@shared/speech-hardware-tier'
import type { InstalledCohereTier } from '../cohere-device-provisioner'
import type { InstalledWhisperTier } from '../whisper-device-provisioner'
import type { InstalledVoxtralFiles } from '../voxtral-provisioner'
import type { CohereSherpaFiles, WhisperSherpaFiles } from '../parakeet'
import type { TinyAsrOptions } from '../tiny-asr'

interface WhisperFeedPayload {
  samples?: unknown
  speaker?: unknown
  startedAt?: unknown
  partial?: unknown
  language?: unknown
}

interface SpeakerLabel {
  name?: string
  displayName?: string
  echo?: boolean
}

interface WhisperTierSettings {
  asrLanguage?: string
  speakerId?: { enabled?: boolean }
  enterpriseLive?: unknown
}

export interface WhisperTierIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  takeHotPath(bucket: 'asr-feed'): boolean
  getTierState(): Promise<WhisperDeviceTierState>
  /** `automatic` is a meeting start asking; a click in Settings is not. */
  installRecommendedTier(automatic: boolean): Promise<InstalledWhisperTier | null>
  removeModels(): Promise<void>
  getVoxtralState?(): Promise<VoxtralDeviceState>
  installVoxtral?(): Promise<InstalledVoxtralFiles | null>
  removeVoxtral?(): Promise<void>
  getCohereState?(): Promise<CohereDeviceState>
  installCohere?(): Promise<InstalledCohereTier | null>
  removeCohere?(): Promise<void>
  bestInstalledCohere?(): Promise<InstalledCohereTier | null>
  cohereSherpaTranscribe?(
    samples: Float32Array,
    files: CohereSherpaFiles,
    options?: { language?: string }
  ): Promise<string>
  /** Throws when TinyASR cannot run the window. */
  tinyAsrTranscribe?(samples: Float32Array, options?: TinyAsrOptions): Promise<string>
  bestInstalledTier(): Promise<InstalledWhisperTier | null>
  whisperSherpaTranscribe(
    samples: Float32Array,
    files: WhisperSherpaFiles,
    options?: { language?: string }
  ): Promise<string>
  getSettings(): WhisperTierSettings
  captureLiveSpeakerKey(startedAt: unknown): string | null
  labelThemAudio(samples: Float32Array, key: string | null, owner: 'live'): Promise<SpeakerLabel | null>
  observeOperatorAudio(samples: Float32Array, key: string | null): Promise<void>
}

const SEPARATION_BUDGET_MS = 1_500
const MAX_SAMPLES = 16_000 * 30
const STATE_CACHE_TTL_MS = 500

function voiceCluster(label: SpeakerLabel | null, visible: string): { cluster?: string } {
  const cluster = typeof label?.name === 'string' ? label.name.trim() : ''
  if (!isSessionSpeakerLabel(cluster) || cluster === visible) return {}
  if (isAnonymousSpeakerName(visible) && !isSessionSpeakerLabel(visible)) return {}
  return { cluster }
}

async function withinBudget(
  task: Promise<SpeakerLabel | null>
): Promise<{ label: SpeakerLabel | null; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ label: null; timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ label: null, timedOut: true }), SEPARATION_BUDGET_MS)
  })
  try {
    return await Promise.race([task.then((label) => ({ label, timedOut: false as const })), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function unavailableState(): WhisperDeviceTierState {
  return {
    status: 'unavailable',
    ready: false,
    available: false,
    recommendedTierId: 'whisper-base',
    installedTierId: null,
    activeTierId: null,
    label: 'Whisper Base',
    bytesTotal: 0,
    bytesDone: 0,
    progress: 0,
    ramGB: 0,
    cpuCores: 1,
    userRemoved: false
  }
}

/**
 * The speech models on disk changed outside the handlers below. A running meeting loads the new model on its next
 * window; speech captured meanwhile waits in the renderer's queue.
 */
export let speechModelsChanged: () => void = () => {}

/** Register hardware-aware Whisper tier state/install/remove and live Sherpa Whisper feed IPC. */
export function registerWhisperTierIpc(deps: WhisperTierIpcDependencies): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    takeHotPath,
    getTierState,
    installRecommendedTier,
    removeModels,
    getVoxtralState,
    installVoxtral,
    removeVoxtral,
    getCohereState,
    installCohere,
    removeCohere,
    bestInstalledCohere,
    cohereSherpaTranscribe,
    tinyAsrTranscribe,
    bestInstalledTier,
    whisperSherpaTranscribe,
    getSettings,
    captureLiveSpeakerKey,
    labelThemAudio,
    observeOperatorAudio
  } = deps

  let cachedState: { value: WhisperDeviceTierState; expiresAt: number } | null = null
  let stateInFlight: Promise<WhisperDeviceTierState> | null = null
  let stateEpoch = 0
  let cachedWhisperInstalled: InstalledWhisperTier | null = null
  let cachedCohereInstalled: InstalledCohereTier | null = null

  const invalidateCaches = (): void => {
    stateEpoch += 1
    cachedState = null
    stateInFlight = null
    cachedWhisperInstalled = null
    cachedCohereInstalled = null
  }
  speechModelsChanged = invalidateCaches

  const readCombinedState = async (options?: { bypassCache?: boolean }): Promise<WhisperDeviceTierState> => {
    const bypass = options?.bypassCache === true
    if (!bypass && cachedState && Date.now() < cachedState.expiresAt) {
      return cachedState.value
    }
    if (!bypass && stateInFlight) {
      return stateInFlight
    }
    const epoch = stateEpoch
    const task = (async (): Promise<WhisperDeviceTierState> => {
      const base = await getTierState()
      const [voxtral, cohere] = await Promise.all([
        getVoxtralState ? getVoxtralState().catch(() => undefined) : Promise.resolve(undefined),
        getCohereState ? getCohereState().catch(() => undefined) : Promise.resolve(undefined)
      ])
      const combined: WhisperDeviceTierState = {
        ...base,
        ...(voxtral ? { voxtral } : {}),
        ...(cohere ? { cohere } : {})
      }
      if (epoch === stateEpoch) {
        cachedState = { value: combined, expiresAt: Date.now() + STATE_CACHE_TTL_MS }
      }
      return combined
    })().finally(() => {
      if (stateInFlight === task) stateInFlight = null
    })
    stateInFlight = task
    return task
  }

  ipcMain.handle(IPC.whisperTierState, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return unavailableState()
    return readCombinedState()
  })

  ipcMain.handle(IPC.whisperTierInstall, async (e, raw?: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in to Métis before downloading this model.' }
    const rawTarget = (raw as { target?: unknown } | null | undefined)?.target
    const target = rawTarget === 'voxtral' ? 'voxtral' : rawTarget === 'cohere' ? 'cohere' : 'whisper'
    invalidateCaches()
    try {
      if (target === 'voxtral') {
        if (!installVoxtral) return { ok: false, error: 'Voxtral audio model is not available on this build.' }
        const installed = await installVoxtral()
        invalidateCaches()
        const state = await readCombinedState({ bypassCache: true })
        if (!installed && !state.voxtral?.ready) {
          return { ok: false, state, error: state.voxtral?.error ?? 'Could not install Mistral Voxtral Realtime 4B.' }
        }
        return { ok: true, state }
      }
      if (target === 'cohere') {
        if (!installCohere) return { ok: false, error: 'Cohere Transcribe 2 is not available on this build.' }
        const installed = await installCohere()
        invalidateCaches()
        const state = await readCombinedState({ bypassCache: true })
        if (!installed && !state.cohere?.ready) {
          return { ok: false, state, error: state.cohere?.error ?? 'Could not install Cohere Transcribe 2.' }
        }
        return { ok: true, state }
      }
      const automatic = (raw as { automatic?: unknown } | null | undefined)?.automatic === true
      const installed = await installRecommendedTier(automatic)
      invalidateCaches()
      const state = await readCombinedState({ bypassCache: true })
      if (!installed && !state.ready) {
        return { ok: false, state, error: state.error ?? 'Could not install the Whisper model.' }
      }
      return { ok: true, state }
    } catch (error) {
      invalidateCaches()
      const state = await readCombinedState({ bypassCache: true }).catch(() => unavailableState())
      const fallbackMsg =
        target === 'voxtral'
          ? 'Could not install Mistral Voxtral Realtime 4B.'
          : target === 'cohere'
            ? 'Could not install Cohere Transcribe 2.'
            : 'Could not install the Whisper model.'
      const message = error instanceof Error && error.message ? error.message : fallbackMsg
      return { ok: false, state, error: message }
    }
  })

  ipcMain.handle(IPC.whisperTierRemove, async (e, raw?: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in to Métis before managing models.' }
    const rawTarget = (raw as { target?: unknown } | null | undefined)?.target
    const target = rawTarget === 'voxtral' ? 'voxtral' : rawTarget === 'cohere' ? 'cohere' : 'whisper'
    invalidateCaches()
    try {
      if (target === 'voxtral') {
        if (!removeVoxtral) {
          return { ok: false, error: 'Voxtral voice-to-text model is not available on this build.' }
        }
        await removeVoxtral()
      } else if (target === 'cohere') {
        if (!removeCohere) {
          return { ok: false, error: 'Cohere Transcribe 2 is not available on this build.' }
        }
        await removeCohere()
      } else {
        await removeModels()
      }
      invalidateCaches()
      const state = await readCombinedState({ bypassCache: true })
      return { ok: true, state }
    } catch (error) {
      invalidateCaches()
      const state = await readCombinedState({ bypassCache: true }).catch(() => unavailableState())
      const fallbackMsg =
        target === 'voxtral'
          ? 'Could not remove Mistral Voxtral Realtime 4B.'
          : target === 'cohere'
            ? 'Could not remove Cohere Transcribe 2.'
            : 'Could not remove the Whisper model.'
      const message = error instanceof Error && error.message ? error.message : fallbackMsg
      return { ok: false, state, error: message }
    }
  })

  const resolveInstalledForFeed = async (
    engine: 'whisper' | 'cohere'
  ): Promise<InstalledWhisperTier | InstalledCohereTier | null> => {
    const epoch = stateEpoch
    if (engine === 'cohere') {
      if (cachedCohereInstalled) return cachedCohereInstalled
      if (!bestInstalledCohere) return null
      const resolved = await bestInstalledCohere()
      if (resolved && epoch === stateEpoch) cachedCohereInstalled = resolved
      return resolved
    }
    if (cachedWhisperInstalled) return cachedWhisperInstalled
    const resolved = await bestInstalledTier()
    if (resolved && epoch === stateEpoch) cachedWhisperInstalled = resolved
    return resolved
  }

  const handleSherpaFeed = async (
    e: IpcMainInvokeEvent,
    payload: unknown,
    engine: 'whisper' | 'cohere' | 'tinyasr'
  ): Promise<
    string | { text: string; echo?: true; name?: string; cluster?: string; separation?: 'warming' | 'unavailable' }
  > => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as WhisperFeedPayload
    if (!(p?.samples instanceof Float32Array)) return ''
    if (p.samples.length > MAX_SAMPLES) return ''
    const settings = getSettings()
    if (!assertCloudOnlyAllowsEngine(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? {}), engine).ok) {
      return ''
    }
    // TinyASR looks its files up by language, on every window.
    const resolved = engine === 'tinyasr' ? null : await resolveInstalledForFeed(engine)
    // Not '': the renderer reads that as silence, and the speech would vanish without being counted.
    if (engine === 'tinyasr' ? !tinyAsrTranscribe : !resolved) {
      throw new Error('No installed speech model can decode this window.')
    }
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const labeling = !partial && p.speaker === 'them'
    const sessionLang = settings.asrLanguage
    const language =
      sessionLang && sessionLang !== 'auto'
        ? sessionLang
        : typeof p.language === 'string' && p.language.trim() && p.language.trim() !== 'auto'
          ? p.language.trim()
          : sessionLang
    const decode = wordsUnlessCancelled(
      engine === 'tinyasr'
        ? // The setting alone: an automatic language is detected, never pinned by the page's locale hint.
          tinyAsrTranscribe!(p.samples, {
            language: sessionLang || 'auto',
            side: p.speaker === 'them' ? 'them' : 'you',
            partial
          })
        : engine === 'cohere'
          ? cohereSherpaTranscribe
            ? cohereSherpaTranscribe(p.samples, resolved!.files, { language })
            : Promise.resolve('')
          : whisperSherpaTranscribe(p.samples, resolved!.files, { language }),
      p
    )
    const labelTask = (labeling ? labelThemAudio(p.samples, speakerKey, 'live') : Promise.resolve(null)).catch(
      () => null
    )
    if (!partial && p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    const [text, raced] = await Promise.all([
      decode,
      labeling ? withinBudget(labelTask) : Promise.resolve({ label: null, timedOut: false })
    ])
    const label = raced.label
    if (label?.echo) return { text: '', echo: true as const }
    const sepEnabled = settings.speakerId?.enabled === true && !voiceNamesAfterStop()
    if (labeling && sepEnabled && text) {
      const visible = systemSpeakerFeed(label, raced.timedOut)
      if (visible.kind === 'name') return { text, name: visible.name, ...voiceCluster(label, visible.name) }
      return { text, name: visible.name, separation: visible.separation }
    }
    if (text && label) return { text, name: label.name }
    return { text }
  }

  ipcMain.handle(IPC.whisperSherpaFeed, (e, payload: unknown) => handleSherpaFeed(e, payload, 'whisper'))
  ipcMain.handle(IPC.cohereSherpaFeed, (e, payload: unknown) => handleSherpaFeed(e, payload, 'cohere'))
  ipcMain.handle(IPC.tinyAsrFeed, (e, payload: unknown) => handleSherpaFeed(e, payload, 'tinyasr'))
}
