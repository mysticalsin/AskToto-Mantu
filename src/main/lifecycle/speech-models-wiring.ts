/** Electron side of the speech model cards, and the one step down for an engine Métis chose itself. */
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { appRequest } from '../net/app-request'
import { COHERE_DEVICE_TIERS, type CohereDeviceTierId } from '@shared/cohere-device-tier'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { steppedDownEngine, type SpeechPcFacts, type SpeechSpeed } from '@shared/speech-model-choice'
import type { SpeechModelRow } from '@shared/speech-model-table'
import { WHISPER_DEVICE_TIERS, type WhisperDeviceTierId } from '@shared/whisper-device-tier'
import { userDataSpeechPackRoot } from '../asr-lean-pack'
import {
  canEverRunCohere,
  getCohereDeviceState,
  installCohereModel,
  maybeAutoInstallCohereForDevice,
  removeCohereModel,
  stopCohereDownload
} from '../cohere-device-provisioner'
import { PARAKEET_TDT_V3_INT8, PARAKEET_ULTRA_INT8, resolveInstalledSpeechPack } from '../features/components'
import type { AutoBackup } from '../features/components/speech-pack/auto-backup'
import { createSystemProxyFetch } from '../features/components/speech-pack/system-proxy-fetch'
import { availableMemoryGB } from '../llm/available-memory'
import { mainLog } from '../logger'
import { hostAllowed } from '../net/egress-policy'
import { registerSpeechModelsIpc } from '../ipc/speech-models-ipc'
import { speechModelsChanged } from '../ipc/whisper-tier-ipc'
import { parakeetModelReady, parakeetRelease } from '../parakeet'
import { speechBackupStatus } from '../speech-backup-status'
import { meetingPace } from '../speech-behind'
import { createSpeechModelLibrary, type SpeechModelLibrary } from '../speech-model-library'
import { getEgressAllowlist, getLockedKeys, getSettings, setSettings, validatedManaged } from '../store'
import {
  SPEECH_DOWNLOADS_BLOCKED,
  speechDownloadsBlocked,
  speechDownloadsBlockedNow
} from '../speech-downloads-blocked'
import {
  getWhisperDeviceTierState,
  installRecommendedWhisperTier,
  maybeAutoInstallBestWhisperForDevice,
  readFreeDiskBytes,
  removeWhisperDeviceModels,
  stopWhisperDownload,
  whisperSherpaRoot
} from '../whisper-device-provisioner'
import { writeChosenTier } from '../speech-chosen-tier'
import {
  checkTinyAsrLoads,
  installedTinyAsr,
  onTinyAsrLoadFailure,
  removeTinyAsrModels,
  TINYASR_MODEL_ID,
  tinyAsrCanRun,
  tinyAsrModelTier,
  tinyAsrUsable,
  tinyAsrUserRemoved
} from '../tiny-asr'

const userFile = (name: string): string => join(app.getPath('userData'), name)
const PARAKEET_WANTED = 'speech-parakeet-wanted'
const AUTOMATIC_ENGINE = 'speech-engine-automatic'

const exists = (name: string): Promise<boolean> =>
  access(userFile(name)).then(
    () => true,
    () => false
  )

let wanted = false
/** A person asked for Parakeet: the lean backup is then not "a second model nothing needs". */
export const parakeetWanted = (): boolean => wanted

let backup: AutoBackup | null = null

export function speechPc(): SpeechPcFacts {
  return {
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: availableMemoryGB() * 1024 ** 3,
    cpuCores: cpus().length,
    freeDiskBytes: readFreeDiskBytes(app.getPath('userData'))
  }
}

export async function readSpeechSpeed(): Promise<SpeechSpeed | null> {
  try {
    const record = JSON.parse(await readFile(userFile('speech-speed.json'), 'utf8')) as SpeechSpeed
    return Number.isFinite(record?.realTimeFactor) && record.realTimeFactor > 0 ? record : null
  } catch {
    return null
  }
}

const companyEngine = (): ReturnType<typeof getSettings>['asrEngine'] | null =>
  getLockedKeys().includes('asrEngine') || 'asrEngine' in validatedManaged() ? getSettings().asrEngine : null

function blockedReason(): string | null {
  const cloudOnly = isCloudOnlyProfile(resolveEnterpriseLiveProfile(getSettings().enterpriseLive ?? {}))
  const policy = cloudOnly ? SPEECH_DOWNLOADS_BLOCKED : speechDownloadsBlocked()
  if (policy) return policy
  return hostAllowed('huggingface.co', getEgressAllowlist()) ? null : 'Your organization blocked the model download.'
}

function tierOf(row: SpeechModelRow) {
  if (row.engine === 'parakeet') return null
  // Which files depends on the meeting language.
  if (row.engine === 'tinyasr') return tinyAsrModelTier(getSettings().asrLanguage || 'auto')
  const whisper = row.engine === 'whisper'
  const spec = whisper
    ? WHISPER_DEVICE_TIERS[row.id as WhisperDeviceTierId]
    : COHERE_DEVICE_TIERS[row.id as CohereDeviceTierId]
  return {
    root: whisper ? whisperSherpaRoot() : userFile('cohere-sherpa'),
    baseUrl: `https://huggingface.co/${spec.repo}/resolve/${spec.revision}`,
    files: spec.files
  }
}

async function automaticDownload(row: SpeechModelRow): Promise<{ progress?: number; error?: string } | undefined> {
  // TinyASR is fetched by the library itself, which reports its own progress.
  if (row.engine === 'tinyasr') return undefined
  const state =
    row.engine === 'whisper'
      ? await getWhisperDeviceTierState().catch(() => null)
      : await getCohereDeviceState().catch(() => null)
  if (state?.label !== row.label) return undefined
  if (state.status === 'downloading') return { progress: state.progress }
  return state.status === 'error' ? { error: state.error ?? 'Try again' } : undefined
}

/** The two models Métis fetches by itself are fetched the same way from their card: one writer, and it resumes. */
async function ownInstaller(row: SpeechModelRow) {
  if (row.engine === 'whisper') {
    const state = await getWhisperDeviceTierState().catch(() => null)
    if (!state?.available) return null
    // A size being downloaded is joined, whichever asked for it. Busy with another size, the installer would answer
    // with that one and never fetch this; idle, it fetches Base.
    const busy = state.status === 'downloading'
    if (busy ? state.label !== row.label : row.id !== 'whisper-base') return null
    return { install: () => installRecommendedWhisperTier({ explicit: false }), stop: stopWhisperDownload }
  }
  if (row.id !== 'cohere-transcribe-2-nano') return null
  // Never decided by the free memory or room of this moment, or two presses could use two downloaders. Short of
  // either now, the installer says so on the card.
  if (!(await canEverRunCohere().catch(() => false))) return null
  return { install: () => installCohereModel({ explicit: true }), stop: stopCohereDownload }
}

async function parakeetState() {
  const installed = await resolveInstalledSpeechPack(
    userDataSpeechPackRoot(),
    PARAKEET_TDT_V3_INT8,
    PARAKEET_ULTRA_INT8
  )
  const lean = backup !== null
  const status = lean ? speechBackupStatus() : null
  const moving = status && ['downloading', 'verifying'].includes(status.state)
  return {
    ready: await parakeetModelReady().catch(() => false),
    included: !lean,
    update: lean && installed.component === PARAKEET_ULTRA_INT8,
    ...(moving && status.bytesTotal > 0 ? { progress: status.bytesDone / status.bytesTotal } : {}),
    ...(status?.state === 'failed' ? { error: 'Try again' } : {})
  }
}

let library: SpeechModelLibrary | null = null
function speechModels(): SpeechModelLibrary {
  return (library ??= createSpeechModelLibrary({
    settings: getSettings,
    setEngine: (engine) => void setSettings({ asrEngine: engine }),
    lockedEngine: companyEngine,
    changed: () => speechModelsChanged(),
    blocked: blockedReason,
    pc: speechPc,
    osLocale: () => app.getLocale?.() ?? null,
    speed: readSpeechSpeed,
    tier: tierOf,
    runnable: async (row) => row.engine !== 'tinyasr' || tinyAsrUsable(),
    automatic: automaticDownload,
    own: ownInstaller,
    // Not net.fetch: it throws on the redirect with which the model host answers every file.
    fetchImpl: createSystemProxyFetch({ request: appRequest }),
    releaseHost: parakeetRelease,
    stopAutomatic: async (engine) => {
      if (engine === 'tinyasr') return removeTinyAsrModels()
      return engine === 'cohere' ? removeCohereModel() : removeWhisperDeviceModels()
    },
    parakeet: {
      state: parakeetState,
      download: () => {
        wanted = true
        void writeFile(userFile(PARAKEET_WANTED), '1\n', 'utf8').catch(() => undefined)
        void backup?.action('backup-enable').then(() => backup?.update())
      },
      cancel: () => {
        wanted = false
        void rm(userFile(PARAKEET_WANTED), { force: true })
        void backup?.action('backup-disable')
      }
    }
  }))
}

export const speechModelDownloading = (): boolean => library?.busy() === true

/** The network returned: the Parakeet backup does not sit out the rest of its pause. */
export function retryParakeetBackup(): void {
  void backup?.action('backup-retry')
}

export function registerSpeechModels(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  backup: AutoBackup | null
}): void {
  backup = deps.backup
  // TinyASR did not load: the cards say so, and Whisper Base is fetched where it is the chosen engine.
  onTinyAsrLoadFailure(() => {
    speechModelsChanged()
    void autoInstallTinyAsr()
  })
  void exists(PARAKEET_WANTED).then((found) => (wanted ||= found))
  registerSpeechModelsIpc({
    ...deps,
    pace: meetingPace.read,
    run: async ({ action, id }) => {
      if (action && action !== 'pace' && id) {
        // A person's own "Use" ends the automatic choice.
        if (action === 'use') await rm(userFile(AUTOMATIC_ENGINE), { force: true })
        // The company's answer may have lapsed since the page was drawn.
        if (action === 'download') await speechDownloadsBlockedNow()
        await speechModels().act(action, id)
      }
      return speechModels().list()
    }
  })
}

/** Remembers, before setup is finished, that the engine in use is one Métis picked. */
export async function noteAutomaticEngine(): Promise<void> {
  const settings = getSettings()
  if (settings.onboardingDone || companyEngine() || (await exists(AUTOMATIC_ENGINE))) return
  await writeFile(userFile(AUTOMATIC_ENGINE), settings.asrEngine, 'utf8')
}

/** Cohere cannot run here right now (free memory or disk): Whisper Base, so this PC still has a working model. */
export async function installBaseIfCohereCannot(): Promise<void> {
  if (getSettings().asrEngine !== 'cohere') return
  const cohere = await getCohereDeviceState()
  if (cohere.ready || cohere.eligible || cohere.userRemoved) return
  await installWhisperBase()
}

async function installWhisperBase(): Promise<void> {
  const whisper = await getWhisperDeviceTierState()
  if (whisper.ready || whisper.userRemoved) return
  await speechModels().act('download', 'whisper-base')
  await speechModels().finished('whisper-base')
}

/**
 * TinyASR's files for the meeting language, fetched by the model library. Where it cannot run here (no component, a
 * language it does not know), Whisper Base instead, so this PC still has a working model.
 */
export async function autoInstallTinyAsr(options: { resetUserRemoved?: boolean } = {}): Promise<void> {
  const settings = getSettings()
  if (settings.asrEngine !== 'tinyasr') return
  // The company's answer may have lapsed since it was last asked.
  await speechDownloadsBlockedNow()
  if (!(await tinyAsrCanRun(settings.asrLanguage || 'auto'))) return installWhisperBase()
  if (!options.resetUserRemoved && (await tinyAsrUserRemoved())) return
  if (!(await speechModels().present(TINYASR_MODEL_ID))) {
    await speechModels().act('download', TINYASR_MODEL_ID)
    await speechModels().finished(TINYASR_MODEL_ID)
  }
  if (await speechModels().present(TINYASR_MODEL_ID)) await checkTinyAsrLoads(settings.asrLanguage || 'auto')
}

/**
 * Whether TinyASR's own files are still to come: false once they are here, removed by the person, or not to be had.
 * Null where TinyASR cannot run, so that Whisper is the model to wait for.
 */
export async function tinyAsrModelPending(): Promise<boolean | null> {
  const language = getSettings().asrLanguage || 'auto'
  if (!(await tinyAsrCanRun(language))) return null
  if ((await tinyAsrUserRemoved()) || (await installedTinyAsr(language))) return false
  const card = (await speechModels().list()).find((entry) => entry.id === TINYASR_MODEL_ID)
  return card?.state !== 'failed' && card?.state !== 'blocked'
}

/** Settings changed the engine: fetch its model. TinyASR's files also follow the meeting language. */
export function fetchChosenSpeechModel(
  before: { asrEngine: string; asrLanguage: string },
  next: { asrEngine: string; asrLanguage: string }
): void {
  const chosen = next.asrEngine !== before.asrEngine
  if (next.asrEngine === 'tinyasr' && (chosen || next.asrLanguage !== before.asrLanguage)) {
    void autoInstallTinyAsr({ resetUserRemoved: chosen })
  }
  if (!chosen) return
  if (next.asrEngine === 'whisper') void maybeAutoInstallBestWhisperForDevice({ resetUserRemoved: true })
  if (next.asrEngine === 'cohere') void maybeAutoInstallCohereForDevice({ resetUserRemoved: true })
}

/** The speed check found this PC too slow: move an automatic engine one step down, once its model is here. */
export async function stepDownIfSlow(speed: SpeechSpeed, captureActive: () => boolean): Promise<void> {
  const marker = userFile(AUTOMATIC_ENGINE)
  const automatic = await readFile(marker, 'utf8').catch(() => null)
  if (automatic === null || companyEngine()) return
  const settings = getSettings()
  // Someone chose another engine since: that choice stays, and nothing here is automatic any more.
  if (automatic.trim() !== settings.asrEngine) return rm(marker, { force: true })
  if (!speed.modelId.startsWith(settings.asrEngine)) return
  const down = steppedDownEngine(settings.asrEngine, speed.realTimeFactor, {
    pc: speechPc(),
    language: settings.asrLanguage,
    osLocale: app.getLocale?.() ?? null
  })
  if (!down || blockedReason()) return
  // Without its component TinyASR would be no step down at all.
  const to = down === 'tinyasr' && !(await tinyAsrUsable()) ? 'whisper' : down
  const id = to === 'cohere' ? 'cohere-transcribe-2-nano' : to === 'tinyasr' ? TINYASR_MODEL_ID : 'whisper-base'
  await speechModels().act('download', id)
  await speechModels().finished(id)
  // The download can outlast the wait for a meeting: never switch under one. The next start switches.
  if (!(await speechModels().present(id)) || captureActive()) return
  // Written before the switch, so the runtime loads Base and not a larger size already on disk.
  if (to === 'whisper') await writeChosenTier(whisperSherpaRoot(), id)
  speechModelsChanged()
  await writeFile(marker, to, 'utf8')
  setSettings({ asrEngine: to })
  mainLog.info(`[speech-speed] ${speed.modelId} is too slow here, now using ${id}`)
}
