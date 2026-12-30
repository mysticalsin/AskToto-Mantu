/** Electron side of the download retry: what the selected Whisper, Cohere or TinyASR engine is still missing, and fetching it. */
import { cpus, totalmem } from 'node:os'
import { net } from 'electron'
import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'
import { getCohereDeviceState, maybeAutoInstallCohereForDevice } from '../cohere-device-provisioner'
import { armOnce } from '../infra/scheduler/speech-backup-schedule'
import { createSpeechDownloadRetry } from '../speech-download-retry'
import { getSettings } from '../store'
import { getWhisperDeviceTierState, maybeAutoInstallBestWhisperForDevice } from '../whisper-device-provisioner'
import {
  autoInstallTinyAsr,
  installBaseIfCohereCannot,
  retryParakeetBackup,
  speechModelDownloading
} from './speech-models-wiring'
import { installedTinyAsr, tinyAsrCanRun, tinyAsrUserRemoved } from '../tiny-asr'

async function whisperMissing(): Promise<boolean> {
  const whisper = await getWhisperDeviceTierState()
  return !whisper.ready && !whisper.userRemoved && whisper.status !== 'unavailable'
}

async function missing(): Promise<boolean> {
  const engine = getSettings().asrEngine
  if (engine === 'whisper') return whisperMissing()
  if (engine === 'tinyasr') {
    const language = getSettings().asrLanguage || 'auto'
    if (!(await tinyAsrCanRun(language))) return whisperMissing()
    return !(await tinyAsrUserRemoved()) && !(await installedTinyAsr(language))
  }
  if (engine !== 'cohere') return false
  const cohere = await getCohereDeviceState()
  if (cohere.ready || cohere.userRemoved) return false
  return cohere.eligible || whisperMissing()
}

async function attempt(): Promise<void> {
  // A download asked for on a card is running: a second writer of the same files would break both.
  if (speechModelDownloading()) return
  const engine = getSettings().asrEngine
  if (engine === 'whisper') await maybeAutoInstallBestWhisperForDevice()
  if (engine === 'tinyasr') await autoInstallTinyAsr()
  if (engine === 'cohere') await maybeAutoInstallCohereForDevice().then(installBaseIfCohereCannot)
}

let retry: ReturnType<typeof createSpeechDownloadRetry> | null = null

export function startSpeechDownloadRetry(captureActive: () => boolean): void {
  retry ??= createSpeechDownloadRetry({
    missing,
    attempt,
    online: () => net.isOnline(),
    onBackOnline: retryParakeetBackup,
    captureActive,
    weak: () => preferredFreshAsrEngine(totalmem(), cpus().length) !== 'parakeet',
    now: Date.now,
    arm: armOnce
  })
  retry.start()
}
