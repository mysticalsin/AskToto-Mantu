import { readFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { chooseSpeechModel } from '@shared/speech-model-choice'
import { bestInstalledCohereTier } from '../cohere-device-provisioner'
import { SELF_TEST_FIXTURE } from '../features/components/speech-pack/manifest'
import { parseFixturePcm, readPinnedFixtureFile } from '../features/components/speech-pack/self-test'
import { availableMemoryGB } from '../llm/available-memory'
import { mainLog } from '../logger'
import { cohereSherpaTranscribe, parakeetModelReady, parakeetTranscribe, whisperSherpaTranscribe } from '../parakeet'
import { createSpeechSpeedCheck, type SpeechSpeedCheckDeps, type SpeechSpeedRecord } from '../speech-speed-check'
import { getSettings } from '../store'
import { atomicSavedWrite } from '../infra/storage/atomic-saved-write'
import { bestInstalledWhisperTier } from '../whisper-device-provisioner'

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
  if (engine !== 'parakeet' || !(await parakeetModelReady())) return null
  return { modelId: 'parakeet-v3', transcribe: (s) => parakeetTranscribe(s) }
}

async function readRecord(): Promise<SpeechSpeedRecord | null> {
  try {
    const record = JSON.parse(await readFile(recordPath(), 'utf8')) as SpeechSpeedRecord
    return Number.isFinite(record?.realTimeFactor) && record.realTimeFactor > 0 ? record : null
  } catch {
    return null
  }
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
    read: readRecord,
    write: (record) => atomicSavedWrite(recordPath(), Buffer.from(JSON.stringify(record)))
  })
  const result = await check()
  if (result.outcome !== 'measured') return
  const { record } = result
  const choice = chooseSpeechModel({
    pc: {
      totalMemoryBytes: totalmem(),
      availableMemoryBytes: availableMemoryGB() * 1024 ** 3,
      cpuCores: record.cores
    },
    language: getSettings().asrLanguage,
    speed: record
  })
  mainLog.info(
    `[speech-speed] ${record.modelId} real-time factor ${record.realTimeFactor.toFixed(2)}, fitting model ${choice.model?.id ?? 'none'}`
  )
}
