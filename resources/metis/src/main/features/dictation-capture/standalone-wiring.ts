/**
 * Standalone dictation, wired to the real operating system: the HUD window, the recognizer, the microphone permission,
 * the Escape key and the focus watch. This is the only place those meet; everything decided about a dictation lives in
 * capture-host.ts and the dictation session, and is tested with fakes.
 *
 * It exists on macOS and Windows only. Elsewhere there is no key watcher or insertion adapter either, so it returns null
 * and the dictation runtime keeps its own (unsupported) path.
 */
import { join } from 'node:path'
import { globalShortcut, systemPreferences } from 'electron'
import { startForegroundWatcher, type ForegroundWatcher } from '../../foreground-watcher'
import { devEnv } from '../../dev-env'
import { mainLog } from '../../logger'
import { ensureParakeetModel, parakeetModelReady, parakeetTranscribeDictation } from '../../parakeet'
import { resolveHandyDictation, transcribeDictationWithHandy } from './handy-dictation'
import { getSettings } from '../../store'
import { getDurableMachineId } from '../../license'
import { resolveSpeechPolicyIdentity } from '../../speech-policy-authority'
import { SpeechBrokerClient } from '../../cloud-stt/broker-client'
import { RelaySpeechSession } from '../../cloud-stt/relay-session'
import { createDictationBroker } from './dictation-broker'
import { displayTarget } from '../../display-target-runtime'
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

export function createStandaloneDictationCapture(
  platform: NodeJS.Platform = process.platform
): DictationCaptureHost | null {
  if (platform !== 'darwin' && platform !== 'win32') return null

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
    ready: parakeetModelReady,
    warmup: () => ensureParakeetModel(),
    now: Date.now
  })

  // The permission handler asks the host, which exists only after the window; bind it late.
  let host: DictationCaptureHost | null = null
  const devServer = devEnv('ELECTRON_RENDERER_URL')
  const hudWindow = createDictationHudWindow({
    platform,
    preload: join(__dirname, '../preload/dictation-hud.js'),
    devUrl: devServer ? new URL('/dictation-hud.html', devServer).toString() : null,
    file: join(__dirname, '../renderer/dictation-hud.html'),
    micWanted: () => host?.busy() === true || host?.armed?.() === true,
    workArea: () => displayTarget.current().workArea,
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
    transcribe: (samples) => {
      const handy = resolveHandyDictation()
      return handy ? transcribeDictationWithHandy(samples, handy) : parakeetTranscribeDictation(samples)
    },
    broker: createDictationBroker({
      readBroker: () => {
        try {
          return getSettings().brokerSpeech
        } catch {
          return null
        }
      },
      readLanguage: () => {
        try {
          const language = getSettings().voiceActions?.dictation?.language
          return typeof language === 'string' ? language : undefined
        } catch {
          return undefined
        }
      },
      readCredentials: () => {
        try {
          const identity = resolveSpeechPolicyIdentity(getSettings(), getDurableMachineId())
          if (!identity) return null
          return {
            operatorUrl: identity.origin,
            operatorLicenseToken: identity.licenseToken,
            deviceIdHash: identity.deviceIdHash
          }
        } catch {
          return null
        }
      },
      createClient: (options) => new SpeechBrokerClient(options),
      createSession: (options) => RelaySpeechSession.create(options),
      now: () => Date.now()
    }),
    warm: () => recognizer.warm(),
    micAccess: () => micAccess(platform),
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
