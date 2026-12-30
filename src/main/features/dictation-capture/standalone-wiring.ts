/**
 * Standalone dictation, wired to the real operating system: the HUD window, the recognizer, the microphone permission,
 * the Escape key and the focus watch. This is the only place those meet; everything decided about a dictation lives in
 * capture-host.ts and the dictation session, and is tested with fakes.
 *
 * It exists on macOS and Windows only. Elsewhere there is no key watcher or insertion adapter either, so it returns null
 * and the dictation runtime keeps its own (unsupported) path.
 */
import { join } from 'node:path'
import { app, globalShortcut, systemPreferences } from 'electron'
import { resolveFrenchLanguageHint } from '@shared/asr-decode-bias'
import { appleSpeechAvailable, appleSpeechLocale, appleSpeechTranscribe } from '../../apple-speech'
import { startForegroundWatcher, type ForegroundWatcher } from '../../foreground-watcher'
import { devEnv } from '../../dev-env'
import { mainLog } from '../../logger'
import { bestInstalledCohereTier } from '../../cohere-device-provisioner'
import {
  cohereSherpaTranscribe,
  ensureParakeetModel,
  parakeetModelReady,
  parakeetTranscribe,
  whisperSherpaTranscribe,
  type CohereSherpaFiles,
  type WhisperSherpaFiles
} from '../../parakeet'
import { getSettings } from '../../store'
import { installedTinyAsr, tinyAsrTranscribe, type TinyAsrOptions } from '../../tiny-asr'
import { bestInstalledWhisperTier } from '../../whisper-device-provisioner'
import { createMenuBarActivityController } from '../../tray/menu-bar-activity'
import { createElectronTrayActivityTarget } from '../../tray/tray-registry'
import { createDictationHudWindow } from '../../windows/dictation-hud-window'
import type { DictationCaptureHost } from '../dictation'
import { createDictationCaptureHost, type EscapeKeyPort, type FocusPort } from './capture-host'
import { createModelWarmer } from './model-warmer'

async function micAccess(platform: NodeJS.Platform): Promise<'granted' | 'denied'> {
  try {
    const status = systemPreferences.getMediaAccessStatus('microphone')
    if (status === 'granted') return 'granted'
    if (status === 'denied' || status === 'restricted') return 'denied'
    // macOS has not asked yet: ask now, because a dictation is the person's own request for the microphone.
    if (platform === 'darwin') return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied'
    // Windows answers the first getUserMedia itself; a refusal comes back from the page as `denied`.
    return 'granted'
  } catch {
    return 'granted'
  }
}

export interface StandaloneDictationSpeechDeps {
  getSettings: () => { asrEngine?: string; asrLanguage?: string }
  getOsLocale: () => string | null
  bestInstalledCohereTier: () => Promise<{ files: CohereSherpaFiles } | null>
  bestInstalledWhisperTier: () => Promise<{ files: WhisperSherpaFiles } | null>
  parakeetModelReady: () => Promise<boolean>
  cohereSherpaTranscribe: (
    samples: Float32Array,
    files: CohereSherpaFiles,
    options?: { priority?: 'dictation' | 'live'; language?: string }
  ) => Promise<string>
  whisperSherpaTranscribe: (
    samples: Float32Array,
    files: WhisperSherpaFiles,
    options?: { priority?: 'dictation' | 'live'; language?: string }
  ) => Promise<string>
  parakeetTranscribe: (
    samples: Float32Array,
    options?: { priority?: 'dictation' | 'live'; language?: string }
  ) => Promise<string>
  installedTinyAsr?: (language: string) => Promise<unknown>
  tinyAsrTranscribe?: (samples: Float32Array, options?: TinyAsrOptions) => Promise<string>
  appleSpeechAvailable?: () => boolean
  appleSpeechTranscribe?: (samples: Float32Array, locale?: string) => Promise<string>
}

export async function shouldWarmParakeetForDictation(deps: StandaloneDictationSpeechDeps): Promise<boolean> {
  const engine = deps.getSettings().asrEngine
  if (engine === 'apple' && deps.appleSpeechAvailable?.()) return false
  if (engine === 'cohere') {
    const installedCohere = await deps.bestInstalledCohereTier().catch(() => null)
    if (installedCohere) return false
  }
  if (engine === 'tinyasr') {
    const language = deps.getSettings().asrLanguage || 'auto'
    if (await deps.installedTinyAsr?.(language).catch(() => null)) return false
  }
  if (engine === 'whisper') {
    const installedWhisper = await deps.bestInstalledWhisperTier().catch(() => null)
    if (installedWhisper) return false
  }
  return deps.parakeetModelReady()
}

export async function transcribeStandaloneDictation(
  samples: Float32Array,
  deps: StandaloneDictationSpeechDeps,
  dictationLanguage?: string
): Promise<string> {
  const settings = deps.getSettings()
  // The dictation language, when the person set one, wins over the meeting's.
  const lang = dictationLanguage && dictationLanguage !== 'auto' ? dictationLanguage : settings.asrLanguage
  const explicitLang = lang && lang !== 'auto' ? lang : undefined
  // A failed Apple Speech or TinyASR run falls through to any model that is ready; reported only when none is.
  let tinyFailure: { error: unknown } | null = null
  let appleFailure: { error: unknown } | null = null
  if (settings.asrEngine === 'apple' && deps.appleSpeechTranscribe && deps.appleSpeechAvailable?.()) {
    try {
      return await deps.appleSpeechTranscribe(samples, appleSpeechLocale(explicitLang) ?? explicitLang)
    } catch (error) {
      appleFailure = { error }
    }
  }
  if (settings.asrEngine === 'cohere' || appleFailure) {
    const installedCohere = await deps.bestInstalledCohereTier().catch(() => null)
    if (installedCohere) {
      return deps.cohereSherpaTranscribe(samples, installedCohere.files, {
        priority: 'dictation',
        ...(explicitLang ? { language: explicitLang } : {})
      })
    }
  }
  if (settings.asrEngine === 'tinyasr' || appleFailure) {
    const installed = await deps.installedTinyAsr?.(explicitLang ?? 'auto').catch(() => null)
    if (installed && deps.tinyAsrTranscribe) {
      try {
        return await deps.tinyAsrTranscribe(samples, {
          priority: 'dictation',
          side: 'you',
          language: explicitLang ?? 'auto'
        })
      } catch (error) {
        tinyFailure = { error }
      }
    }
  }
  if (settings.asrEngine === 'whisper' || settings.asrEngine === 'tinyasr' || appleFailure) {
    const installedWhisper = await deps.bestInstalledWhisperTier().catch(() => null)
    if (installedWhisper) {
      return deps.whisperSherpaTranscribe(samples, installedWhisper.files, {
        priority: 'dictation',
        ...(explicitLang ? { language: explicitLang } : {})
      })
    }
  }
  const failure = appleFailure ?? tinyFailure
  if (failure && !(await deps.parakeetModelReady().catch(() => false))) throw failure.error
  let language: 'fr' | null = null
  try {
    language = resolveFrenchLanguageHint({
      session: lang,
      osLocale: deps.getOsLocale()
    })
  } catch {
    language = null
  }
  return deps.parakeetTranscribe(samples, { priority: 'dictation', ...(language ? { language } : {}) })
}

/** What a turn of the standalone window is decoded with on this computer. */
const standaloneSpeech = (): StandaloneDictationSpeechDeps => ({
  getSettings,
  getOsLocale: () => {
    try {
      return app.getLocale()
    } catch {
      return null
    }
  },
  bestInstalledCohereTier,
  bestInstalledWhisperTier,
  parakeetModelReady,
  cohereSherpaTranscribe,
  whisperSherpaTranscribe,
  parakeetTranscribe,
  installedTinyAsr,
  tinyAsrTranscribe,
  appleSpeechAvailable,
  appleSpeechTranscribe
})

/** Whether Parakeet does the turns of the standalone window, so that loading it ahead of one is of use. */
export const standaloneTurnUsesParakeet = (): Promise<boolean> => shouldWarmParakeetForDictation(standaloneSpeech())

export function createStandaloneDictationCapture(
  platform: NodeJS.Platform = process.platform
): DictationCaptureHost | null {
  if (platform !== 'darwin' && platform !== 'win32') return null

  const speechDeps = standaloneSpeech()

  const focusListeners = new Set<() => void>()
  let watcher: ForegroundWatcher | null = null
  const startWatcher = (): void => {
    watcher ??= startForegroundWatcher(() => {
      for (const listener of [...focusListeners]) listener()
    })
  }
  const stopWatcher = (): void => {
    watcher?.stop()
    watcher = null
  }
  const focus: FocusPort = {
    current: () => {
      const info = watcher?.current()
      return info ? `${info.windowId}:${info.pid}` : null
    },
    onChange: (callback) => {
      focusListeners.add(callback)
      return () => void focusListeners.delete(callback)
    }
  }
  const escape: EscapeKeyPort = {
    register: (callback) => {
      try {
        return globalShortcut.register('Escape', callback)
      } catch {
        return false
      }
    },
    unregister: () => {
      try {
        globalShortcut.unregister('Escape')
      } catch {
        /* nothing to give back */
      }
    }
  }

  // The recognizer loads its model on first use; the key going down starts that load (never a download).
  const recognizer = createModelWarmer({
    ready: () => shouldWarmParakeetForDictation(speechDeps),
    warmup: () => ensureParakeetModel(),
    now: Date.now
  })

  // The permission handler asks the host, which exists only after the window; bind it late.
  let host: DictationCaptureHost | null = null
  const devServer = devEnv('ELECTRON_RENDERER_URL')
  const menuBarActivity = createMenuBarActivityController({
    platform,
    enabled: getSettings().voiceActions?.dictation?.menuBarActivityGlyph !== false,
    target: createElectronTrayActivityTarget()
  })
  const hudWindow = createDictationHudWindow({
    platform,
    preload: join(__dirname, '../preload/dictation-hud.js'),
    devUrl: devServer ? new URL('/dictation-hud.html', devServer).toString() : null,
    file: join(__dirname, '../renderer/dictation-hud.html'),
    micWanted: () => host?.busy() === true || host?.armed?.() === true,
    displayId: () => getSettings().voiceActions?.dictation?.hudDisplayId ?? null,
    menuBarActivity,
    warn: (message) => mainLog.warn(message)
  })
  host = createDictationCaptureHost({
    hud: {
      ...hudWindow,
      prepare: () => {
        hudWindow.prepare()
        startWatcher()
      },
      idle: stopWatcher,
      dispose: () => {
        stopWatcher()
        hudWindow.dispose()
      }
    },
    transcribe: (samples) =>
      transcribeStandaloneDictation(samples, speechDeps, getSettings().voiceActions?.dictation?.language),
    warm: () => recognizer.warm(),
    micAccess: () => micAccess(platform),
    micLabel: () => getSettings().micDeviceLabel,
    micGranted: () => {
      try {
        return systemPreferences.getMediaAccessStatus('microphone') === 'granted'
      } catch {
        return false
      }
    },
    escape,
    focus,
    now: Date.now
  })
  return host
}
