/** The meeting cloud speech dropped, on a PC that must not download Parakeet: its own model carries on. */
import { cpus, totalmem } from 'node:os'
import { bestInstalledCohereTier } from '../cohere-device-provisioner'
import {
  cohereSherpaTranscribe,
  ensureParakeetModel,
  parakeetModelReady,
  parakeetTranscribe,
  whisperSherpaTranscribe
} from '../parakeet'
import { commandsUseLiveModel } from '../speech-command-model'
import { getAdminLocalSpeechPackPolicy, getSettings } from '../store'
import { bestInstalledWhisperTier } from '../whisper-device-provisioner'
import { installedTinyAsr, tinyAsrTranscribe } from '../tiny-asr'

type Decode = (samples: Float32Array, options?: { language?: string }) => Promise<string>

/**
 * What decodes a meeting that cloud speech dropped, on a weak PC that has no Parakeet: the selected engine's own model,
 * else Whisper when Cohere or TinyASR cannot load. Null: Parakeet serves, as before.
 */
async function standIn(): Promise<Decode | null> {
  const { asrEngine, asrLanguage } = getSettings()
  const hardware = { totalMemoryBytes: totalmem(), cpuCount: cpus().length }
  // Parakeet "ready" in this question asks only whether this is a weak PC on a light model of its own.
  if (!commandsUseLiveModel(asrEngine, hardware, true) || getAdminLocalSpeechPackPolicy() === 'blocked') return null
  if (await parakeetModelReady().catch(() => false)) return null
  const session = asrLanguage && asrLanguage !== 'auto' ? asrLanguage : undefined
  if (asrEngine === 'cohere') {
    const cohere = await bestInstalledCohereTier().catch(() => null)
    if (cohere) return (samples) => cohereSherpaTranscribe(samples, cohere.files, { language: session })
  }
  if (asrEngine === 'tinyasr' && (await installedTinyAsr(session ?? 'auto').catch(() => null))) {
    return (samples) => tinyAsrTranscribe(samples, { language: session })
  }
  const whisper = await bestInstalledWhisperTier().catch(() => null)
  if (!whisper) return null
  // Never the caller's hint: it can come from the computer's locale, and Whisper would force it on the meeting.
  return (samples) => whisperSherpaTranscribe(samples, whisper.files, { language: session })
}

export const speechStandInReady = async (): Promise<boolean> => (await standIn()) !== null

export async function meetingSpeechReady(): Promise<boolean> {
  return (await speechStandInReady()) || parakeetModelReady()
}

export async function ensureMeetingSpeech(onProgress?: (pct: number) => void): Promise<void> {
  if (!(await speechStandInReady())) await ensureParakeetModel(onProgress)
}

export async function transcribeMeetingSpeech(samples: Float32Array, options?: { language?: 'fr' }): Promise<string> {
  const decode = await standIn()
  return decode ? decode(samples, options) : parakeetTranscribe(samples, options)
}
