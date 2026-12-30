import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'
import type { Settings } from '@shared/ipc'
import type { SpeechPackProgress } from '@shared/speech-pack'
import { BACKUP_MIN_FIRST_ATTEMPT_MS, backupBackoff } from '../../../infra/scheduler/speech-backup-schedule'
import type {
  AutoBackupPorts,
  BackupAction,
  BackupActionResult,
  BackupState,
  BackupStatus,
  BackupBlockReason
} from './auto-backup-types'
import type { PackageRuntimeContract } from './package-contract'
import type { AutoBackupAdmitResult } from './service-auto-backup'
import { freshBackupState, type SpeechBackupErrorKind, type SpeechBackupState } from './speech-backup-state'

/**
 * The automatic on-device speech backup (LS-2): pure scheduling logic over injected ports. A lean install uses cloud
 * speech by default and downloads the pinned Parakeet model in the background at low priority; this module decides
 * when to try, how long to wait after a failure and what to tell the user. It never touches the network, the disk or
 * a timer itself. The service admits the transfer (`admitAutoBackup`), the engine moves and verifies the bytes, and
 * `infra/scheduler/speech-backup-schedule.ts` owns the single outer timer. Every event it audits is content-free.
 */
const RECHECK_MS = 15_000
const SOON_MS = 5_000
const DISK_RECHECK_MS = 60 * 60_000

export type {
  AutoBackupPorts,
  BackupAction,
  BackupActionResult,
  BackupAuditEvent,
  BackupBlockReason,
  BackupState,
  BackupStatus
} from './auto-backup-types'

/** The backup exists only on a verified lean package; full and development packages bundle Parakeet. */
export function shouldArmAutoBackup(contract: PackageRuntimeContract): boolean {
  return contract.status === 'verified' && contract.profile === 'lean'
}

type SpeechHardware = { totalMemoryBytes: number; availableMemoryBytes: number; cpuCount: number }

/**
 * A PC too weak for the Parakeet default (the fresh-setup tier rules) with Whisper, Cohere or TinyASR selected. It should not
 * run two model downloads at once, so the backup waits for that engine's own model.
 */
export function speechBackupWaitsForEngineModel(engine: string, hardware: SpeechHardware): boolean {
  const weak = preferredFreshAsrEngine(hardware.totalMemoryBytes, hardware.cpuCount) !== 'parakeet'
  return (engine === 'whisper' || engine === 'cohere' || engine === 'tinyasr') && weak
}

/** On the managed cloud route the engine's own model never downloads, so waiting for it would never end. */
export function speechBackupHoldsForEngine(
  settings: Pick<Settings, 'asrEngine' | 'brokerSpeech'>,
  hardware: SpeechHardware
): boolean {
  if (settings.brokerSpeech?.transport === 'broker-v1') return false
  return speechBackupWaitsForEngineModel(settings.asrEngine, hardware)
}

/**
 * Whether the backup is a second model this PC should not have. On a weak PC the selected engine's own model hears
 * commands and dictation, and stands in when cloud speech fails.
 */
export function speechBackupIsSecondModel(settings: Pick<Settings, 'asrEngine'>, hardware: SpeechHardware): boolean {
  return speechBackupWaitsForEngineModel(settings.asrEngine, hardware)
}

/** Whether the engine's own model will not use the network any further: ready, failed, refused or removed. */
export function engineModelSettled(model: { ready: boolean; status: string; userRemoved: boolean }): boolean {
  return model.ready || model.userRemoved || model.status === 'error' || model.status === 'unavailable'
}

export function createAutoBackup(ports: AutoBackupPorts) {
  let state: SpeechBackupState | null = null
  let cancelTimer: (() => void) | null = null
  let unsubscribe: (() => void) | null = null
  let stopped = false
  let inFlight = false
  let started = false
  let downloadEvents = 0
  let ready = false
  /** Not downloading because it would be a second model. Published as "no backup", so no screen waits for it. */
  let deferred = false
  /** Waiting for the engine's own model. Also published as "no backup", so screens follow that model instead. */
  let holding = false
  let blocked: BackupBlockReason | null = null
  let diskWaitBytes: number | null = null
  let status: BackupStatus = { state: 'waiting', bytesDone: 0, bytesTotal: ports.bytesTotal, nextAttemptAt: null }

  const setStatus = (next: Partial<BackupStatus> & { state: BackupState }): void => {
    if (stopped) return
    status = { bytesDone: status.bytesDone, bytesTotal: ports.bytesTotal, nextAttemptAt: null, ...next }
    try {
      if (deferred || holding) ports.onDeferred?.(holding)
      else ports.onStatus?.({ ...status })
    } catch {
      // A broken observer must not change the schedule.
    }
  }
  const persist = async (patch: Partial<SpeechBackupState>): Promise<void> => {
    if (!state) return
    state = { ...state, ...patch }
    await ports.store.save(state).catch(() => undefined)
  }
  const clearTimer = (): void => {
    cancelTimer?.()
    cancelTimer = null
  }
  const schedule = (ms: number): void => {
    clearTimer()
    if (stopped) return
    cancelTimer = ports.arm(ms, () => void attempt())
  }
  const soon = (): void => {
    setStatus({ state: 'waiting' })
    schedule(SOON_MS)
  }
  /** Drops the partial download (no resume) and gives the next transfer a new scope; the verified pack is never touched. */
  const discard = async (): Promise<void> => {
    await ports.discardPartial().catch(() => undefined)
    await persist({ resumeScope: freshBackupState(ports.newScope).resumeScope })
  }
  /** The status of a verified pack: off when the user turned the backup off, otherwise ready. */
  const readyStatus = (): void =>
    setStatus(state?.userDisabled ? { state: 'off' } : { state: 'ready', bytesDone: ports.bytesTotal })
  const markReady = async (announce: boolean): Promise<void> => {
    inFlight = false
    ready = true
    holding = false
    diskWaitBytes = null
    readyStatus()
    if (announce) ports.audit('speech.backup.ready', { componentId: ports.componentId })
    await persist({ attempts: 0, consecutiveTamper: 0, lastErrorKind: null, nextAttemptAt: null })
  }
  const applyBlock = (): boolean => {
    const reason = ports.blockReason()
    if (reason === null) return false
    holding = false
    if (blocked !== reason) {
      blocked = reason
      clearTimer()
      // A block (or turning the backup off) discards the partial, even if the transfer was already paused by the
      // policy change; only a quit, or a policy change that still allows the transfer, leaves it paused.
      if (!ready) void discard()
      ports.audit('speech.backup.blocked', { reason })
    }
    setStatus({ state: 'blocked-by-policy', bytesDone: ready ? ports.bytesTotal : status.bytesDone })
    return true
  }

  /** While deferred, the PC's own model answers for the backup: cloud speech falls back to it. */
  const watchStandIn = async (): Promise<void> => {
    const offered = (): boolean =>
      !stopped && deferred && !state?.userDisabled && !['policy', 'cloud-only'].includes(ports.blockReason() ?? '')
    const ready = offered() && (await ports.standInReady?.().catch(() => false)) === true
    if (stopped || !deferred) return
    if (ready && offered()) {
      const bytes = ports.bytesTotal
      ports.onStatus?.({ state: 'ready', bytesDone: bytes, bytesTotal: bytes, nextAttemptAt: null })
    } else ports.onDeferred?.(false)
    clearTimer()
    cancelTimer = ports.arm(RECHECK_MS, () => void watchStandIn())
  }

  /** Never touches bytes on disk: a ready pack stays in use and a partial one can resume later. */
  const applyDeferral = (): boolean => {
    const next = !ready && !inFlight && ports.secondModel?.() === true
    if (next === deferred) return next
    deferred = next
    if (next) {
      holding = false
      clearTimer()
      setStatus({ state: 'off' })
      if (ports.standInReady) void watchStandIn()
    } else if (state?.userDisabled) setStatus({ state: 'off' })
    else resume()
    return next
  }
  /** After a deferral: a retry time saved before it still holds. */
  const resume = (): void => {
    const nextAttemptAt = state?.nextAttemptAt ?? null
    const wait = (nextAttemptAt ?? 0) - ports.now()
    if (wait <= SOON_MS) return soon()
    setStatus({ state: state?.lastErrorKind ? 'retrying' : 'waiting', nextAttemptAt })
    schedule(wait)
  }
  const engineModelPending = async (): Promise<boolean> =>
    ports.engineModelPending ? (await ports.engineModelPending().catch(() => false)) === true : false

  async function attempt(): Promise<void> {
    cancelTimer = null
    if (stopped || !state || inFlight || ready) return
    if (state.userDisabled) return setStatus({ state: 'off' })
    if (await ports.isReady().catch(() => false)) return markReady(false)
    if (applyBlock()) return
    if (applyDeferral()) return ports.standInReady ? watchStandIn() : undefined
    if (ports.engineModelPending) {
      holding = await engineModelPending()
      if (stopped || inFlight || state.userDisabled) return
      if (holding) {
        setStatus({ state: 'waiting' })
        return schedule(RECHECK_MS)
      }
    }
    if (ports.captureActive()) {
      setStatus({ state: 'waiting' })
      return schedule(RECHECK_MS)
    }
    if (diskWaitBytes !== null) {
      const free = await ports.freeBytes().catch(() => 0)
      if (free < diskWaitBytes) return schedule(DISK_RECHECK_MS)
    }
    inFlight = true
    started = false
    downloadEvents = 0
    const result = await ports.admit({
      componentId: ports.componentId,
      manifestIdentity: ports.manifestIdentity,
      resumeScope: state.resumeScope
    })
    if (stopped) return
    if (!result.ok) {
      inFlight = false
      return onRefused(result.reason)
    }
    setStatus({ state: 'waiting', bytesDone: status.bytesDone })
  }

  async function onRefused(reason: Extract<AutoBackupAdmitResult, { ok: false }>['reason']): Promise<void> {
    if (reason === 'already-ready') return markReady(false)
    if (reason === 'capture-active' || reason === 'busy') {
      setStatus({ state: 'waiting' })
      return schedule(reason === 'busy' ? SOON_MS : RECHECK_MS)
    }
    if (reason === 'policy-blocked' || reason === 'egress-blocked') {
      if (!applyBlock()) {
        blocked = reason === 'egress-blocked' ? 'egress' : 'policy'
        ports.audit('speech.backup.blocked', { reason: blocked })
        setStatus({ state: 'blocked-by-policy' })
      }
      return
    }
    if (reason !== 'closing') await fail('http', undefined, `refused: ${reason}`)
  }

  async function fail(
    kind: SpeechBackupErrorKind,
    bytes?: { requiredBytes?: number; freeBytes?: number },
    cause?: string
  ): Promise<void> {
    if (!state) return
    inFlight = false
    const attempts = kind === 'disk' ? state.attempts : state.attempts + 1
    const consecutiveTamper = kind === 'tamper' ? state.consecutiveTamper + 1 : 0
    const plan = backupBackoff({ attempt: attempts, kind, consecutiveTamper, random: ports.random })
    const nextAttemptAt = plan.delayMs === null ? null : ports.now() + plan.delayMs
    diskWaitBytes = kind === 'disk' ? (bytes?.requiredBytes ?? 0) : null
    setStatus({
      state: kind === 'disk' ? 'needs-space' : plan.terminal ? 'failed' : 'retrying',
      nextAttemptAt,
      ...(kind === 'disk' ? { requiredBytes: bytes?.requiredBytes, freeBytes: bytes?.freeBytes } : {})
    })
    ports.audit('speech.backup.failed', { componentId: ports.componentId, kind, attempt: attempts, cause })
    if (plan.delayMs !== null) schedule(plan.delayMs)
    await persist({ attempts, consecutiveTamper, lastErrorKind: kind, nextAttemptAt })
  }

  /** Content-free record of why a transfer stopped without failing, so a restart is never unexplained. */
  const interrupted = (what: string): void => {
    const cause = ports.captureActive() ? 'capture-active' : (ports.blockReason() ?? what)
    ports.audit('speech.backup.interrupted', { componentId: ports.componentId, cause, bytesDone: status.bytesDone })
  }

  async function onError(): Promise<void> {
    if (stopped || !inFlight) return
    const engineState = ports.engineState()
    const kind = engineState.status === 'error' ? engineState.kind : 'http'
    const cause = engineState.status === 'error' ? engineState.detail : undefined
    if (kind === 'cancelled' || kind === 'policy') {
      inFlight = false
      interrupted(kind === 'policy' ? 'authority-changed' : 'cancelled')
      if (state?.userDisabled || blocked !== null) return
      if (kind === 'policy' && applyBlock()) return
      setStatus({ state: 'waiting' })
      return schedule(RECHECK_MS)
    }
    await fail(kind, engineState.status === 'error' ? engineState : undefined, cause)
  }

  const onProgress = (progress: SpeechPackProgress): void => {
    if (stopped || progress.componentId !== ports.componentId || !inFlight) return
    // Turned off while the transfer still runs: progress that lands before the cancel must not overwrite 'off'.
    // The terminal events below still clear inFlight, and a ready after a turn-off already maps to 'off'.
    if (state?.userDisabled && progress.state !== 'ready' && progress.state !== 'paused' && progress.state !== 'error')
      return
    if (progress.state === 'downloading') {
      // The engine's first event is its own zero; the second reports the bytes already on disk, so it is the resume point.
      downloadEvents += 1
      if (!started && downloadEvents >= 2) {
        started = true
        ports.audit('speech.backup.started', {
          componentId: ports.componentId,
          bytesTotal: progress.bytesTotal,
          resumedBytes: progress.bytesDone
        })
      }
      setStatus({ state: 'downloading', bytesDone: progress.bytesDone, bytesTotal: progress.bytesTotal })
    } else if (progress.state === 'verifying' || progress.state === 'self-testing') {
      setStatus({ state: 'verifying', bytesDone: progress.bytesTotal, bytesTotal: progress.bytesTotal })
    } else if (progress.state === 'ready') {
      void markReady(true)
    } else if (progress.state === 'paused') {
      // Paused by a meeting (the capture fence), the user or a policy block: not a failure. Range resumes it later.
      inFlight = false
      interrupted('paused')
      if (state?.userDisabled || blocked !== null) return
      setStatus({ state: 'waiting', bytesDone: status.bytesDone })
      schedule(RECHECK_MS)
    } else if (progress.state === 'error') {
      void onError()
    }
  }

  return {
    /** Loads the persisted schedule and arms the first attempt (at least 60 s after launch). */
    async start(): Promise<void> {
      let loaded: SpeechBackupState
      try {
        loaded = await ports.store.load()
      } catch {
        // The saved choice (maybe "turn off backup") cannot be read: fail closed. Never arm, never download and
        // never write the state file this launch (state stays null, so persist/stop/action all do nothing).
        if (!stopped) setStatus({ state: 'off' })
        return
      }
      if (stopped) return
      state = loaded
      if (state.manifestIdentity !== ports.manifestIdentity) {
        // No history keeps its fresh scope. A different manifest gets a fresh schedule and a new scope, so no old partial is reused.
        state =
          state.manifestIdentity === null
            ? { ...state, manifestIdentity: ports.manifestIdentity }
            : {
                ...freshBackupState(ports.newScope),
                manifestIdentity: ports.manifestIdentity,
                userDisabled: state.userDisabled
              }
        await ports.store.save(state).catch(() => undefined)
      }
      unsubscribe = ports.subscribe(onProgress)
      if (state.userDisabled) setStatus({ state: 'off' })
      if (await ports.isReady().catch(() => false)) await markReady(false)
      if (stopped || ready || applyBlock() || state.userDisabled || applyDeferral()) return
      if (ports.engineModelPending) {
        holding = await engineModelPending()
        if (stopped) return
      }
      const wait = Math.max(BACKUP_MIN_FIRST_ATTEMPT_MS, (state.nextAttemptAt ?? 0) - ports.now())
      setStatus({ state: state.lastErrorKind ? 'retrying' : 'waiting', nextAttemptAt: state.nextAttemptAt })
      schedule(wait)
    },
    /** Called on the existing 1 s authority poll: stops a transfer that a policy change forbids, and resumes after it clears. */
    refresh(): void {
      if (stopped || !state) return
      if (applyBlock()) return
      const wasDeferred = deferred
      // Leaving the deferral schedules the attempt itself.
      if (applyDeferral() || wasDeferred) {
        blocked = null
        return
      }
      if (holding && !inFlight && ports.holdsForEngine?.() === false) {
        holding = false
        return soon()
      }
      if (blocked === null) return
      blocked = null
      if (ready || state.userDisabled) readyStatus()
      else if (!inFlight) soon()
    },
    async action(action: BackupAction): Promise<BackupActionResult> {
      if (!state || stopped) return { ok: false, reason: 'unavailable' }
      if (ports.blockReason() !== null) return { ok: false, reason: 'policy-blocked' }
      if (action === 'backup-disable') {
        clearTimer()
        holding = false
        setStatus({ state: 'off', bytesDone: ready ? ports.bytesTotal : 0 })
        // Persist first: state.userDisabled is set synchronously, so the cancel event that follows is not mistaken for a failure.
        await persist({ userDisabled: true })
        if (!ready) await discard()
        ports.audit('speech.backup.disabled_by_user', {})
        return { ok: true }
      }
      if (action === 'backup-enable') {
        if (state.userDisabled) {
          await persist({ userDisabled: false })
          if (ready) readyStatus()
          else if (!inFlight) soon()
        }
        return { ok: true }
      }
      if (state.userDisabled) return { ok: false, reason: 'unavailable' }
      // A deferred backup has nothing to retry, and retrying would withdraw the model standing in for it.
      if (ready || inFlight || deferred) return { ok: true }
      await persist({ attempts: 0, consecutiveTamper: 0, nextAttemptAt: null })
      soon()
      return { ok: true }
    },
    /** A person asked for the newer build of a pack that is already usable. */
    update(): void {
      if (stopped || !state || inFlight) return
      ready = false
      soon()
    },
    status: (): BackupStatus => ({ ...status }),
    /** Cancels the timer and writes the state before the service shuts down. */
    async stop(): Promise<void> {
      stopped = true
      clearTimer()
      unsubscribe?.()
      unsubscribe = null
      if (state) await ports.store.save(state).catch(() => undefined)
    }
  }
}
/** Whether the on-device backup may be used for fallback or command speech: only a verified, enabled, allowed pack. */
export const backupUsable = (status: Pick<BackupStatus, 'state'>): boolean => status.state === 'ready'

export type AutoBackup = ReturnType<typeof createAutoBackup>
