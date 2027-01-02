/** The voice-command and dictation-assist decode: the live model where Parakeet would be a second one. */
import { cpus, totalmem } from 'node:os'
import { app } from 'electron'
import { bestInstalledCohereTier } from '../cohere-device-provisioner'
import { transcribeStandaloneDictation } from '../features/dictation-capture/standalone-wiring'
import {
  cohereSherpaTranscribe,
  ensureParakeetModel,
  parakeetModelReady,
  parakeetTranscribe,
  whisperSherpaTranscribe
} from '../parakeet'
import { commandsUseLiveModel } from '../speech-command-model'
import { getSettings } from '../store'
import { bestInstalledWhisperTier } from '../whisper-device-provisioner'
import { installedTinyAsr, tinyAsrTranscribe } from '../tiny-asr'

export { ensureMeetingSpeech, meetingSpeechReady, transcribeMeetingSpeech } from './speech-stand-in'

/** Whether the selected engine's own model is on this computer. */
export async function liveSpeechModelReady(): Promise<boolean> {
  const engine = getSettings().asrEngine
  if (engine === 'cohere') return Boolean(await bestInstalledCohereTier().catch(() => null))
  if (engine === 'tinyasr') {
    return Boolean(await installedTinyAsr(getSettings().asrLanguage || 'auto').catch(() => null))
  }
  if (engine === 'whisper') return Boolean(await bestInstalledWhisperTier().catch(() => null))
  return false
}

async function useLiveModel(): Promise<boolean> {
  const hardware = { totalMemoryBytes: totalmem(), cpuCount: cpus().length }
  const engine = getSettings().asrEngine
  if (!commandsUseLiveModel(engine, hardware, await parakeetModelReady().catch(() => false))) return false
  return liveSpeechModelReady()
}

export async function ensureCommandSpeechModel(): Promise<void> {
  if (!(await useLiveModel())) await ensureParakeetModel()
}

export async function transcribeCommandSpeech(
  samples: Float32Array,
  options?: { priority?: 'dictation' | 'live'; language?: string }
): Promise<string> {
  if (!(await useLiveModel())) return parakeetTranscribe(samples, options)
  const speech = {
    getSettings,
    getOsLocale: () => app.getLocale?.() ?? null,
    bestInstalledCohereTier,
    bestInstalledWhisperTier,
    parakeetModelReady,
    cohereSherpaTranscribe,
    whisperSherpaTranscribe,
    parakeetTranscribe,
    installedTinyAsr,
    tinyAsrTranscribe
  }
  return transcribeStandaloneDictation(samples, speech, options?.language)
}
