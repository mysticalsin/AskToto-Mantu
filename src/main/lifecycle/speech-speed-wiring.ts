import { cpus } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { bestInstalledCohereTier } from '../cohere-device-provisioner'
import { SELF_TEST_FIXTURE } from '../features/components/speech-pack/manifest'
import { parseFixturePcm, readPinnedFixtureFile } from '../features/components/speech-pack/self-test'
import { mainLog } from '../logger'
import { cohereSherpaTranscribe, parakeetModelReady, parakeetTranscribe, whisperSherpaTranscribe } from '../parakeet'
import { createSpeechSpeedCheck, type SpeechSpeedCheckDeps, type SpeechSpeedRecord } from '../speech-speed-check'
import { getSettings } from '../store'
import { noteAutomaticEngine, readSpeechSpeed, stepDownIfSlow } from './speech-models-wiring'
import { atomicSavedWrite } from '../infra/storage/atomic-saved-write'
import { bestInstalledWhisperTier } from '../whisper-device-provisioner'
import { installedTinyAsr, TINYASR_MODEL_ID, tinyAsrTranscribe } from '../tiny-asr'

const recordPath = (): string => join(app.getPath('userData'), 'speech-speed.json')

/** The model the selected engine runs on this PC right now. Apple Speech has nothing to time. */
async function installedLiveModel(): ReturnType<SpeechSpeedCheckDeps['liveModel']> {
  const settings = getSettings()
  // An organization cloud-only profile runs no speech model here, so there is nothing to time.
  if (isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? {}))) return null
  const engine = settings.asrEngine
  if (engine === 'whisper') {
    const tier = await bestInstalledWhisperTier()
    return tier && { modelId: tier.tier.id, transcribe: (s) => whisperSherpaTranscribe(s, tier.files) }
  }
  if (engine === 'cohere') {
    const tier = await bestInstalledCohereTier()
    return (
      tier && { modelId: tier.tier.id, transcribe: (s) => cohereSherpaTranscribe(s, tier.files, { language: 'en' }) }
    )
  }
  if (engine === 'tinyasr') {
    const language = settings.asrLanguage || 'auto'
    if (!(await installedTinyAsr(language))) return null
    return { modelId: TINYASR_MODEL_ID, transcribe: (s) => tinyAsrTranscribe(s, { language }) }
  }
  if (engine !== 'parakeet' || !(await parakeetModelReady())) return null
  return { modelId: 'parakeet-v3', transcribe: (s) => parakeetTranscribe(s) }
}

export async function runSpeechSpeedCheck(captureActive: () => boolean): Promise<void> {
  const resources = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..', 'resources')
  const check = createSpeechSpeedCheck({
    captureActive,
    clip: async () => {
      const path = join(resources, 'speech-pack-fixtures', SELF_TEST_FIXTURE.name)
      return new Float32Array(parseFixturePcm(await readPinnedFixtureFile(path, SELF_TEST_FIXTURE)))
    },
    liveModel: installedLiveModel,
    machine: () => ({ cpu: cpus()[0]?.model ?? '', cores: cpus().length }),
    now: () => performance.now(),
    read: async () => (await readSpeechSpeed()) as SpeechSpeedRecord | null,
    write: (record) => atomicSavedWrite(recordPath(), Buffer.from(JSON.stringify(record)))
  })
  await noteAutomaticEngine()
  const result = await check()
  if (result.outcome !== 'measured' && result.outcome !== 'already') return
  const { record } = result
  if (result.outcome === 'measured') {
    mainLog.info(`[speech-speed] ${record.modelId} real-time factor ${record.realTimeFactor.toFixed(2)}`)
  }
  await stepDownIfSlow(record, captureActive)
}
