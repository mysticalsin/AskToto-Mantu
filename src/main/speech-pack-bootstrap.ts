import { app } from 'electron'
import { appRequest } from './net/app-request'
import { cpus, totalmem } from 'node:os'
import { METIS_PACKAGE_PROFILE } from '@shared/package-profile'
import { assertCloudOnlyAllowsEngine, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { SpeechPackActionRequestSchema, type SpeechPackActionResult } from '@shared/speech-pack'
import { getPublishedSettingsObservation, getSettingsObservationEpoch } from './settings-observation'
import { registerHighTierAsrModelFetch } from './ipc/asr-model-download'
import { registerExplicitLocalModelEnsure } from './ipc/local-model-provisioning'
import {
  configureFreshLeanSpeechDefaults,
  getAdminLocalSpeechPackPolicy,
  getEgressAllowlist,
  getSettings,
  getSpeechPackPolicyIdentity,
  getSpeechPackSelectionIdentity,
  readSettingsAtAuthorityBoundary
} from './store'
import { getCohereDeviceState } from './cohere-device-provisioner'
import { bestInstalledWhisperTier, getWhisperDeviceTierState } from './whisper-device-provisioner'
import { parakeetModelReady } from './parakeet'
import { asrModelMetadataReadyForEngine } from './asr-bundled-ensure'
import { getSpeechPolicyAuthorityStatus } from './model-policy-client'
import { resolveTrustedSpeechPackPolicy } from './speech-downloads-blocked'
import { getPackageRuntimeContract, onPackageDamaged } from './features/components/speech-pack/package-runtime-state'
import { engineRuntimeClosureReady } from './features/components/speech-pack/runtime-components'
import {
  configurePackageRuntimeContractProvider,
  createPackageRuntimeContractProvider,
  createSpeechPackService
} from './features/components'
import { registerSpeechPackIpc } from './ipc/speech-pack-ipc'
import { registerSpeechRouteIpc } from './ipc/speech-route-ipc'
import { registerMeetingMarksIpc } from './ipc/meeting-marks-ipc'
import { parakeetWanted, registerSpeechModels, tinyAsrModelPending } from './lifecycle/speech-models-wiring'
import { speechStandInReady } from './lifecycle/speech-stand-in'
import { hostAllowed } from './net/egress-policy'
import { auditLog } from './logger'
import { createSpeechPackEngine } from './features/components/speech-pack/engine'
import { createSystemProxyFetch } from './features/components/speech-pack/system-proxy-fetch'
import {
  createAutoBackup,
  shouldArmAutoBackup,
  engineModelSettled,
  speechBackupIsSecondModel,
  speechBackupHoldsForEngine,
  type AutoBackup,
  type BackupAction,
  type BackupBlockReason
} from './features/components/speech-pack/auto-backup'
import { availableBytesAtPath, nearestExistingPath } from './features/components/speech-pack/download'
import { PARAKEET_TDT_V3_INT8, PARAKEET_ULTRA_INT8, componentBytes } from './features/components/speech-pack/manifest'
import { componentManifestIdentity, resolveInstalledSpeechPack } from './features/components/speech-pack/resolver'
import { AUTO_BACKUP_HOST } from './features/components/speech-pack/service-auto-backup'
import {
  createSpeechBackupStateStore,
  speechBackupStatePath
} from './features/components/speech-pack/speech-backup-state'
import { availableMemoryGB } from './llm/available-memory'
import { publishSpeechBackupStatus, speechBackupStatus, speechBackupUsable } from './speech-backup-status'
import { armOnce } from './infra/scheduler/speech-backup-schedule'
import { localModelFactsFromMain, startComponentOffload } from './component-offload-bootstrap'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { startSpeechPackPoll, waitForSpeechPackQuitFlush } from './infra/scheduler/speech-pack-poll'
import { QUIT_FLUSH_CEILING_MS } from './lifecycle/app-quit-lifecycle'
import type { QuitTrace } from './lifecycle/quit-trace'

const speechHardware = () => ({
  totalMemoryBytes: totalmem(),
  availableMemoryBytes: availableMemoryGB() * 1024 ** 3,
  cpuCount: cpus().length
})

const holdsForEngine = (): boolean => speechBackupHoldsForEngine(getSettings(), speechHardware())

/** Only a weak PC with a light model of its own selected ever asks for that model. */
async function engineModelPending(): Promise<boolean> {
  if (!holdsForEngine()) return false
  const engine = getSettings().asrEngine
  if (engine === 'tinyasr') {
    const pending = await tinyAsrModelPending()
    if (pending !== null) return pending
  }
  const model = engine === 'cohere' ? await getCohereDeviceState() : await getWhisperDeviceTierState()
  return !engineModelSettled(model)
}

/** Backup states that still need the authority poll: it is waiting to start, transferring, or about to retry. */
const BACKUP_WATCHED_STATES: ReadonlySet<string> = new Set(['waiting', 'downloading', 'verifying', 'retrying'])

/** Short TTL for per-chunk download authorization; epoch changes and refresh() invalidate immediately. */
export const TRANSFER_POLICY_CACHE_TTL_MS = 250

export interface SpeechTransferPolicySnapshot {
  allows: boolean
  identity: string
  selectedEngine: 'whisper' | 'parakeet' | 'apple'
  selectionIdentity: string
  cloudOnlyParakeetBlocked: boolean
}

/**
 * Coalesces per-chunk `transferStillAuthorized` policy reads during active 600 MB+ downloads so each TCP
 * chunk does not re-stat settings and throw ENOENT on absent managed-config.json thousands of times/sec.
 * Invalidates synchronously on any settings observation epoch change, explicit `invalidate()`, or TTL expiry.
 */
export function createSpeechTransferPolicyCache(deps: {
  readEpoch: () => number
  now?: () => number
  ttlMs?: number
  evaluate: () => SpeechTransferPolicySnapshot
}): {
  policyAllowsTransfer: () => boolean
  policyIdentity: () => string
  selectedEngine: () => 'whisper' | 'parakeet' | 'apple'
  selectionIdentity: () => string
  cloudOnlyParakeetBlocked: () => boolean
  invalidate: () => void
} {
  const now = deps.now ?? Date.now
  const ttlMs = deps.ttlMs ?? TRANSFER_POLICY_CACHE_TTL_MS
  let cached: { at: number; epoch: number; value: SpeechTransferPolicySnapshot } | null = null
  const read = (): SpeechTransferPolicySnapshot => {
    const t = now()
    const epoch = deps.readEpoch()
    if (cached && cached.epoch === epoch && t - cached.at < ttlMs) return cached.value
    const value = deps.evaluate()
    cached = { at: t, epoch: deps.readEpoch(), value }
    return value
  }
  return {
    policyAllowsTransfer: () => read().allows,
    policyIdentity: () => read().identity,
    selectedEngine: () => read().selectedEngine,
    selectionIdentity: () => read().selectionIdentity,
    cloudOnlyParakeetBlocked: () => read().cloudOnlyParakeetBlocked,
    invalidate: () => {
      cached = null
    }
  }
}

export function registerOptionalModelProvisioningIpc(options: {
  ipcMain: Electron.IpcMain
  assertMainWindow: (event: Electron.IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  ensureLocalModel: (
    modelId: string,
    authorized: () => Promise<boolean>,
    validateCurrent: () => boolean
  ) => Promise<boolean>
  captureActive: () => boolean
  captureIdentity: () => string
  localModelIdentity: () => string
  currentModelPolicyIdentity: () => string
  refreshScreenPreprocess: () => void
  logProvisioningFailure: (error: unknown) => void
  auditAsrTransfer: () => void
}): void {
  const packageRuntimeAvailable = async (): Promise<boolean> => {
    const contract = await getPackageRuntimeContract()
    return contract.status !== 'invalid' && contract.profile !== 'lean'
  }
  const readSettings = async () => {
    const authority = await readSettingsAtAuthorityBoundary()
    return {
      ...authority,
      modelPolicy: getSpeechPolicyAuthorityStatus(authority.settings)
    }
  }
  registerExplicitLocalModelEnsure({
    ipcMain: options.ipcMain,
    assertMainWindow: options.assertMainWindow,
    runtimeAvailable: packageRuntimeAvailable,
    captureActive: options.captureActive,
    captureIdentity: options.captureIdentity,
    localModelIdentity: options.localModelIdentity,
    currentModelPolicyIdentity: options.currentModelPolicyIdentity,
    readSettings,
    ensure: options.ensureLocalModel,
    onReady: options.refreshScreenPreprocess,
    onFailure: options.logProvisioningFailure
  })
  registerHighTierAsrModelFetch({
    ipcMain: options.ipcMain,
    assertMainWindow: options.assertMainWindow,
    authenticated: options.requireAuth,
    runtimeAvailable: packageRuntimeAvailable,
    authorityReadable: async () => {
      const authority = await readSettingsAtAuthorityBoundary()
      return (
        authority.readable &&
        resolveTrustedSpeechPackPolicy(authority.settings, authority.localSpeechPack) !== 'blocked'
      )
    },
    onTransfer: options.auditAsrTransfer
  })
}

export async function prepareSpeechPackRuntime(resourcesRoot: string, packaged: boolean) {
  const packageRuntimeContract = createPackageRuntimeContractProvider({
    resourcesRoot,
    compiledProfile: packaged ? METIS_PACKAGE_PROFILE : 'development',
    appVersion: app.getVersion()
  })
  configurePackageRuntimeContractProvider(packageRuntimeContract)
  const verifiedPackageContract = await packageRuntimeContract()
  await configureFreshLeanSpeechDefaults(packaged ? METIS_PACKAGE_PROFILE : 'full', verifiedPackageContract)
  return { packageRuntimeContract, verifiedPackageContract }
}

export function startSpeechPackDesktopFromMain(options: {
  resourcesRoot: string
  packaged: boolean
  rootDir: string
  fixtureWavPath: string
  packageRuntimeContract: Parameters<typeof createSpeechPackService>[0]['packageRuntimeContract']
  verifiedPackageContract: Awaited<
    ReturnType<NonNullable<Parameters<typeof createSpeechPackService>[0]['packageRuntimeContract']>>
  >
  captureActive: () => boolean
  captureIdentity: () => string
  requireAuth: () => boolean
  ipcMain: Parameters<typeof registerSpeechPackIpc>[0]['ipcMain']
  assertMainWindow: Parameters<typeof registerSpeechPackIpc>[0]['assertMainWindow']
  sendProgress: Parameters<typeof registerSpeechPackIpc>[0]['sendProgress']
  quitTrace?: QuitTrace
}) {
  const policyCache = createSpeechTransferPolicyCache({
    readEpoch: getSettingsObservationEpoch,
    evaluate: () => {
      const settings = getSettings()
      const allows =
        getPublishedSettingsObservation()?.readable === true &&
        resolveTrustedSpeechPackPolicy(settings, getAdminLocalSpeechPackPolicy()) !== 'blocked'
      return {
        allows,
        identity: `${getSpeechPackPolicyIdentity()}:${getSpeechPolicyAuthorityStatus(settings).identity}`,
        selectedEngine:
          settings.asrEngine === 'cohere' || settings.asrEngine === 'tinyasr' ? 'parakeet' : settings.asrEngine,
        selectionIdentity: getSpeechPackSelectionIdentity(),
        cloudOnlyParakeetBlocked: !assertCloudOnlyAllowsEngine(
          resolveEnterpriseLiveProfile(settings.enterpriseLive ?? {}),
          'parakeet'
        ).ok
      }
    }
  })
  const policyAllowsTransfer = policyCache.policyAllowsTransfer
  const lean = shouldArmAutoBackup(options.verifiedPackageContract)
  let egressChecked = { at: 0, allowed: true }
  const egressAllowed = (): boolean => {
    // The managed allowlist is read from disk; the 1 s authority poll must not re-read it every tick.
    if (Date.now() - egressChecked.at > 30_000)
      egressChecked = { at: Date.now(), allowed: hostAllowed(AUTO_BACKUP_HOST, getEgressAllowlist()) }
    return egressChecked.allowed
  }
  const blockReason = (): BackupBlockReason | null =>
    !policyAllowsTransfer()
      ? 'policy'
      : policyCache.cloudOnlyParakeetBlocked()
        ? 'cloud-only'
        : !egressAllowed()
          ? 'egress'
          : null
  return startSpeechPackDesktop({
    ...options,
    onBeforeRefresh: () => policyCache.invalidate(),
    // The lean installer carries the runtime and downloads only the pinned model data. Parakeet is the default engine, so
    // the first download runs at full speed; a meeting pauses it (capture fence) and it resumes from the partial.
    ...(lean ? { backupStatus: speechBackupStatus } : {}),
    hostAllowed: (host) => hostAllowed(host, getEgressAllowlist()),
    autoBackup: lean
      ? (service) => {
          const component = PARAKEET_TDT_V3_INT8
          const manifestIdentity = componentManifestIdentity(component)
          const backup = createAutoBackup({
            componentId: component.id,
            manifestIdentity,
            bytesTotal: componentBytes(component),
            store: createSpeechBackupStateStore(speechBackupStatePath(app.getPath('userData'))),
            arm: armOnce,
            now: Date.now,
            random: Math.random,
            blockReason,
            captureActive: options.captureActive,
            secondModel: () => !parakeetWanted() && speechBackupIsSecondModel(getSettings(), speechHardware()),
            engineModelPending,
            holdsForEngine,
            standInReady: speechStandInReady,
            admit: (request) => service.admitAutoBackup(request),
            engineState: () => service.autoBackupEngineState(),
            // Ready means the verified pack AND the package-carried sherpa runtime that loads it.
            // A person who asked for the update no longer counts the earlier build as done.
            isReady: async () =>
              engineRuntimeClosureReady('parakeet', options.verifiedPackageContract) &&
              (
                await resolveInstalledSpeechPack(
                  options.rootDir,
                  component,
                  parakeetWanted() ? undefined : PARAKEET_ULTRA_INT8
                )
              ).readiness.status === 'ready',
            freeBytes: async () => availableBytesAtPath(await nearestExistingPath(options.rootDir)),
            discardPartial: async () => {
              await service.action({ componentId: component.id, action: 'cancel', manifestIdentity })
              await rm(join(options.rootDir, '.staging', component.id), { recursive: true, force: true })
            },
            subscribe: (listener) => service.subscribe(listener),
            onStatus: publishSpeechBackupStatus,
            onDeferred: (queued) => publishSpeechBackupStatus(null, queued),
            audit: (event, detail) => auditLog(event, detail)
          })
          publishSpeechBackupStatus(backup.status())
          void backup.start()
          return backup
        }
      : undefined,
    localModelFacts: localModelFactsFromMain,
    modelsOnDisk: async () => {
      const found = new Set<'whisper' | 'parakeet'>()
      if (await parakeetModelReady().catch(() => false)) found.add('parakeet')
      if (await bestInstalledWhisperTier().catch(() => null)) found.add('whisper')
      return found
    },
    offload: { receiptsPath: join(app.getPath('userData'), 'component-offload-receipts.json') },
    selectedEngine: policyCache.selectedEngine,
    selectionIdentity: policyCache.selectionIdentity,
    policyAllowsTransfer,
    policyIdentity: policyCache.policyIdentity,
    refreshAuthority: async () => {
      policyCache.invalidate()
      const authority = await readSettingsAtAuthorityBoundary()
      policyCache.invalidate()
      return (
        authority.readable &&
        resolveTrustedSpeechPackPolicy(authority.settings, authority.localSpeechPack) !== 'blocked'
      )
    },
    refreshRollbackAuthority: async () => (await readSettingsAtAuthorityBoundary()).readable,
    rollbackAuthorityCurrent: () => {
      try {
        return getPublishedSettingsObservation()?.readable === true
      } catch {
        return false
      }
    },
    engineRuntimeReady: (engine) => engineRuntimeClosureReady(engine, options.verifiedPackageContract),
    engineModelReady: (engine) => asrModelMetadataReadyForEngine(engine, options.verifiedPackageContract.profile)
  })
}

export function startSpeechPackDesktop(options: {
  resourcesRoot: string
  packaged: boolean
  rootDir: string
  fixtureWavPath: string
  selectedEngine: () => 'whisper' | 'parakeet' | 'apple'
  selectionIdentity?: () => string
  policyAllowsTransfer: () => boolean
  policyIdentity?: () => string
  refreshAuthority?: Parameters<typeof createSpeechPackService>[0]['refreshAuthority']
  refreshRollbackAuthority?: Parameters<typeof createSpeechPackService>[0]['refreshRollbackAuthority']
  rollbackAuthorityCurrent?: Parameters<typeof createSpeechPackService>[0]['rollbackAuthorityCurrent']
  captureActive: () => boolean
  captureIdentity?: () => string
  /** Signed-in gate for the meeting-bar mark IPC; the marks handler is registered only when given. */
  requireAuth?: () => boolean
  packageRuntimeContract?: Parameters<typeof createSpeechPackService>[0]['packageRuntimeContract']
  engineModelReady?: Parameters<typeof createSpeechPackService>[0]['engineModelReady']
  engineRuntimeReady?: Parameters<typeof createSpeechPackService>[0]['engineRuntimeReady']
  localModelFacts?: Parameters<typeof createSpeechPackService>[0]['localModelFacts']
  modelsOnDisk?: Parameters<typeof createSpeechPackService>[0]['modelsOnDisk']
  engineTiming?: Parameters<typeof createSpeechPackService>[0]['engineTiming']
  backupStatus?: Parameters<typeof createSpeechPackService>[0]['backupStatus']
  hostAllowed?: Parameters<typeof createSpeechPackService>[0]['hostAllowed']
  /** The lean automatic Parakeet backup (LS-2); built once the service exists and absent on full/development. */
  autoBackup?: (service: ReturnType<typeof createSpeechPackService>) => AutoBackup | null
  /** Optional-component offload (G87); absent in tests that only exercise the speech-pack surface. */
  offload?: { receiptsPath: string }
  /** Optional hook run before each authority poll or explicit refresh (e.g. invalidate cached policy reads). */
  onBeforeRefresh?: () => void
  ipcMain: Parameters<typeof registerSpeechPackIpc>[0]['ipcMain']
  assertMainWindow: Parameters<typeof registerSpeechPackIpc>[0]['assertMainWindow']
  sendProgress: Parameters<typeof registerSpeechPackIpc>[0]['sendProgress']
  quitTrace?: QuitTrace
}) {
  const packageRuntimeContract =
    options.packageRuntimeContract ??
    createPackageRuntimeContractProvider({
      resourcesRoot: options.resourcesRoot,
      compiledProfile: options.packaged ? METIS_PACKAGE_PROFILE : 'development',
      appVersion: app.getVersion()
    })
  configurePackageRuntimeContractProvider(packageRuntimeContract)
  // Package facts are read once at this explicit startup boundary and reused by status and runtime consumers.
  void packageRuntimeContract().catch(() => undefined)
  const downloadFetch = createSystemProxyFetch({ request: appRequest })
  const service = createSpeechPackService({
    ...options,
    createEngine: (engineOptions) => createSpeechPackEngine({ ...engineOptions, fetch: downloadFetch }),
    packageRuntimeContract,
    policyAllowsTransfer: () => {
      try {
        return options.policyAllowsTransfer() === true
      } catch {
        return false
      }
    },
    policyIdentity: options.policyIdentity
  })
  let closing: Promise<void> | null = null
  let quitPending = false
  let quitReady = false
  const refresh = (): void => {
    if (closing) return
    try {
      options.onBeforeRefresh?.()
      service.policyChanged()
      service.selectionChanged()
      service.captureActivityChanged(options.captureActive())
      backup?.refresh()
    } catch {
      // An unknown live authority must stop background work, never start or resume it.
      service.captureActivityChanged(true)
    }
  }
  const backup = options.autoBackup?.(service) ?? null
  // It starts on the first answer about the package. If its files then turn out to be damaged, nobody may count on it.
  if (backup)
    onPackageDamaged(() => {
      void backup.stop()
      publishSpeechBackupStatus(null)
    })
  const requireAuth = options.requireAuth
  if (requireAuth) registerSpeechModels({ ...options, requireAuth, backup })
  refresh()
  const unregisterSpeech = registerSpeechPackIpc({
    ...options,
    service,
    backupAction: backup ? (value) => backupActionResult(backup, value) : undefined
  })
  // The renderer's report that a meeting continued on the on-device backup (LS-2): audit plus the saved route.
  const unregisterRoute = registerSpeechRouteIpc({
    ipcMain: options.ipcMain,
    assertMainWindow: options.assertMainWindow,
    audit: (event, detail) => auditLog(event, detail),
    captureActive: options.captureActive,
    backupUsable: speechBackupUsable,
    captureEpoch: options.captureIdentity
  })
  const requireAuthForMarks = options.requireAuth
  const unregisterMarks = requireAuthForMarks
    ? registerMeetingMarksIpc({
        ipcMain: options.ipcMain,
        assertMainWindow: options.assertMainWindow,
        requireAuth: requireAuthForMarks
      })
    : (): void => {}
  const offload = options.offload
    ? startComponentOffload({
        service,
        rootDir: options.rootDir,
        receiptsPath: options.offload.receiptsPath,
        captureActive: options.captureActive,
        ipcMain: options.ipcMain,
        assertMainWindow: options.assertMainWindow
      })
    : null
  const unregister = (): void => {
    offload?.stop()
    unregisterMarks()
    unregisterRoute()
    unregisterSpeech()
  }
  // Poll only while there is something to watch: an engine exists, or the backup is waiting, transferring or retrying.
  const watching = (): boolean => service.hasEngine() || BACKUP_WATCHED_STATES.has(backup?.status()?.state ?? 'off')
  const poll = startSpeechPackPoll(refresh, watching)
  const unsubscribeProgress = service.subscribe(() => poll.wake()) // an install or repair starting reports progress
  const desktop = {
    refresh: (): void => {
      refresh()
      poll.wake() // the settings, policy and capture events that call this may have started work
    },
    shutdown(): Promise<void> {
      if (closing) return closing
      poll.stop()
      unsubscribeProgress()
      let cleanupFailed = false
      try {
        unregister()
      } catch {
        cleanupFailed = true
      }
      if (options.quitTrace?.enabled) {
        options.quitTrace.mark('PACK_SHUTDOWN_START')
        options.quitTrace.mark(service.hasEngine() ? 'PACK_ENGINE_PRESENT' : 'PACK_ENGINE_NONE')
      }
      // The backup cancels its timer and writes its state first; only then does the service cancel the transfer.
      const serviceShutdown = backup
        ? // The service shuts down whatever the backup's stop does, so a failed state write can never strand quit.
          backup
            .stop()
            .then(
              () => service.shutdown(),
              () => service.shutdown()
            )
        : service.shutdown()
      closing = serviceShutdown
      if (cleanupFailed)
        closing = closing.then(() => {
          throw new Error('Speech pack cleanup failed')
        })
      if (options.quitTrace?.enabled) {
        const trace = options.quitTrace
        const record = (phase: 'PACK_SHUTDOWN_SETTLED' | 'PACK_SHUTDOWN_REJECTED'): void => {
          try {
            trace.mark(phase)
          } catch {
            /* diagnostics must not alter the shutdown barrier */
          }
        }
        void closing.then(
          () => record('PACK_SHUTDOWN_SETTLED'),
          () => record('PACK_SHUTDOWN_REJECTED')
        )
      }
      return closing
    },
    beforeQuit(event: { preventDefault(): void }, quit: () => void, meetingFlushPending = false): void {
      if (quitReady) return
      event.preventDefault()
      if (quitPending) return
      quitPending = true
      const resume = (): void => {
        quitReady = true
        if (options.quitTrace?.enabled) {
          options.quitTrace.mark('PACK_QUIT_RESUME')
          options.quitTrace.call('PACK_RESUME', quit)
        } else {
          quit()
        }
      }
      // allSettled waits for shutdown with no cap, so a hung pack used to preventDefault every later
      // quit and the process never reached will-quit. The ceiling resumes quit on its own.
      let resumed = false
      let deadline: ReturnType<typeof setTimeout> | undefined
      const resumeOnce = (): void => {
        if (resumed) return
        resumed = true
        if (deadline) clearTimeout(deadline)
        resume()
      }
      void Promise.allSettled([
        desktop.shutdown(),
        meetingFlushPending ? waitForSpeechPackQuitFlush() : Promise.resolve()
      ]).then(resumeOnce)
      deadline = setTimeout(resumeOnce, QUIT_FLUSH_CEILING_MS)
    }
  }
  return desktop
}

/** The `backup-*` actions on the existing speech-pack action channel; null leaves every other request to the service. */
async function backupActionResult(backup: AutoBackup, value: unknown): Promise<SpeechPackActionResult | null> {
  const parsed = SpeechPackActionRequestSchema.safeParse(value)
  if (!parsed.success || !parsed.data.action.startsWith('backup-')) return null
  const { componentId, manifestIdentity, action } = parsed.data
  if (componentId !== PARAKEET_TDT_V3_INT8.id) return { ok: false, reason: 'invalid-request' }
  if (manifestIdentity !== componentManifestIdentity(PARAKEET_TDT_V3_INT8))
    return { ok: false, reason: 'stale-manifest' }
  return backup.action(action as BackupAction)
}
