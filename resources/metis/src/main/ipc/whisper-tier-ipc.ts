/**
 * IPC handlers for hardware-aware offline Whisper tiers (sherpa-onnx).
 * Kept separate from src/main/ipc/asr-feed-ipc.ts to preserve exact handler ordering contracts.
 */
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
  installRecommendedTier(): Promise<InstalledWhisperTier | null>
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
    bestInstalledTier,
    whisperSherpaTranscribe,
    getSettings,
    captureLiveSpeakerKey,
    labelThemAudio,
    observeOperatorAudio
  } = deps

  const readCombinedState = async (): Promise<WhisperDeviceTierState> => {
    const base = await getTierState()
    const [voxtral, cohere] = await Promise.all([
      getVoxtralState ? getVoxtralState().catch(() => undefined) : Promise.resolve(undefined),
      getCohereState ? getCohereState().catch(() => undefined) : Promise.resolve(undefined)
    ])
    return {
      ...base,
      ...(voxtral ? { voxtral } : {}),
      ...(cohere ? { cohere } : {})
    }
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
    try {
      if (target === 'voxtral') {
        if (!installVoxtral) return { ok: false, error: 'Voxtral audio model is not available on this build.' }
        const installed = await installVoxtral()
        const state = await readCombinedState()
        if (!installed && !state.voxtral?.ready) {
          return { ok: false, state, error: state.voxtral?.error ?? 'Could not install Mistral Voxtral Realtime 4B.' }
        }
        return { ok: true, state }
      }
      if (target === 'cohere') {
        if (!installCohere) return { ok: false, error: 'Cohere Transcribe 2 is not available on this build.' }
        const installed = await installCohere()
        const state = await readCombinedState()
        if (!installed && !state.cohere?.ready) {
          return { ok: false, state, error: state.cohere?.error ?? 'Could not install Cohere Transcribe 2.' }
        }
        return { ok: true, state }
      }
      const installed = await installRecommendedTier()
      const state = await readCombinedState()
      if (!installed && !state.ready) {
        return { ok: false, state, error: state.error ?? 'Could not install the Whisper model.' }
      }
      return { ok: true, state }
    } catch (error) {
      const state = await readCombinedState().catch(() => unavailableState())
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
      const state = await readCombinedState()
      return { ok: true, state }
    } catch (error) {
      const state = await readCombinedState().catch(() => unavailableState())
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

  const handleSherpaFeed = async (
    e: IpcMainInvokeEvent,
    payload: unknown,
    engine: 'whisper' | 'cohere'
  ): Promise<
    | string
    | { text: string; echo?: true; name?: string; cluster?: string; separation?: 'warming' | 'unavailable' }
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
    const resolved =
      engine === 'cohere'
        ? bestInstalledCohere
          ? await bestInstalledCohere()
          : null
        : await bestInstalledTier()
    if (!resolved) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const labeling = !partial && p.speaker === 'them'
    const language = typeof p.language === 'string' && p.language.trim() ? p.language : settings.asrLanguage
    const decode =
      engine === 'cohere'
        ? cohereSherpaTranscribe
          ? cohereSherpaTranscribe(p.samples, resolved.files, { language })
          : Promise.resolve('')
        : whisperSherpaTranscribe(p.samples, resolved.files, { language })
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
    const sepEnabled = settings.speakerId?.enabled === true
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
}
