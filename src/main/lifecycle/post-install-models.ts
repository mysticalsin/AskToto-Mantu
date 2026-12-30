import type { Settings } from '@shared/ipc'
import { meetingListening, whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { provisionLocalModel } from '../local-model-provisioning'
import { ensureLocalModel } from '../llm/local-model-download'
import { ensureSpeakerEmbeddingModel } from '../speaker-model-ensure'
import { ensureSegmentationModel } from '../speaker-segmentation-ensure'
import { maybeAutoInstallBestWhisperForDevice } from '../whisper-device-provisioner'
import { maybeAutoInstallCohereForDevice } from '../cohere-device-provisioner'
import { runAsMaintenance } from '../infra/scheduler/maintenance'
import { autoInstallTinyAsr, installBaseIfCohereCannot } from './speech-models-wiring'
import { startSpeechDownloadRetry } from './speech-retry-wiring'
import { runSpeechSpeedCheck } from './speech-speed-wiring'

export interface PostInstallModelDeps {
  getSettings: () => Pick<Settings, 'asrEngine' | 'localLlm'>
  getAllowedProviders: () => readonly string[] | null
  installWhisper: () => Promise<unknown>
  installCohere: () => Promise<unknown>
  installTinyAsr?: () => Promise<unknown>
  ensureLocalModel: (modelId: string) => Promise<boolean>
  ensureSpeakerEmbedding: () => Promise<unknown>
  ensureSpeakerSegmentation: () => Promise<unknown>
  checkSpeed?: () => Promise<unknown>
}

/**
 * Trigger one-time post-install model downloads from Hugging Face in the background after boot.
 *
 * Every underlying provisioner verifies exact byte size + SHA-256 against its persisted copy under
 * `<userData>` and exits immediately with zero network requests once downloaded, so subsequent
 * launches and app upgrades never re-download models. Lean Parakeet backup is scheduled separately
 * by `speech-pack-bootstrap.ts` (`createAutoBackup`).
 */
export function triggerPostInstallModelProvisioning(deps: PostInstallModelDeps): void {
  const settings = deps.getSettings()
  const installed =
    settings.asrEngine === 'whisper'
      ? deps.installWhisper()
      : settings.asrEngine === 'cohere'
        ? deps.installCohere()
        : settings.asrEngine === 'tinyasr' && deps.installTinyAsr
          ? deps.installTinyAsr()
          : Promise.resolve()
  // Timing needs the model on disk; a failed install can still leave an older one worth timing.
  void installed
    .catch(() => undefined)
    .then(() => deps.checkSpeed?.())
    .catch(() => undefined)

  if (settings.localLlm?.enabled) {
    void provisionLocalModel(
      settings.localLlm,
      deps.getAllowedProviders(),
      (modelId) => deps.ensureLocalModel(modelId),
      'automatic'
    ).catch(() => undefined)
  }

  void deps.ensureSpeakerEmbedding().catch(() => undefined)
  void deps.ensureSpeakerSegmentation().catch(() => undefined)
}

export function triggerDefaultPostInstallModels(
  getSettings: () => Pick<Settings, 'asrEngine' | 'localLlm'>,
  getAllowedProviders: () => readonly string[] | null,
  captureActive: () => boolean
): void {
  // Downloads and their checksum passes are heavy: never during a meeting.
  if (meetingListening())
    return void whenMeetingOver().then(() =>
      triggerDefaultPostInstallModels(getSettings, getAllowedProviders, captureActive)
    )
  startSpeechDownloadRetry(captureActive)
  triggerPostInstallModelProvisioning({
    getSettings,
    getAllowedProviders,
    installWhisper: () => maybeAutoInstallBestWhisperForDevice(),
    installCohere: () => maybeAutoInstallCohereForDevice().then(installBaseIfCohereCannot),
    installTinyAsr: () => autoInstallTinyAsr(),
    ensureLocalModel: (modelId) => ensureLocalModel(modelId),
    ensureSpeakerEmbedding: () => ensureSpeakerEmbeddingModel(),
    ensureSpeakerSegmentation: () => ensureSegmentationModel(),
    checkSpeed: () => runAsMaintenance(() => runSpeechSpeedCheck(captureActive))
  })
}
