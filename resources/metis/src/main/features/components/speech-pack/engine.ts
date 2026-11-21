/**
 * engine.ts: the on-device speech-pack engine (M2-0475).
 *
 * Layout under `rootDir` (userData/speech-packs):
 *
 *   .staging/<id>/<version>/   files land here, each verified before it gets its real name
 *   .staging/<id>/work/        archive download and extraction scratch (removed before activation)
 *   <id>/<version>/            the activated pack appears by ONE rename of the staging directory
 *   <id>/active.json           written last, via a temporary file and a rename
 *
 * ACTIVATION ORDER, AND WHY IT IS SAFE TO KILL THE PROCESS BETWEEN ANY TWO STEPS
 *
 *   1. every file in staging re-verified (length + sha256)
 *   2. the injected self-test decodes the pinned fixture to non-empty text
 *   3. an existing <id>/<version> is renamed aside to <version>.old-<ts>   (never deleted first)
 *   4. rename staging -> <id>/<version>      (atomic: the directory is whole or absent)
 *   5. write active.json.tmp, rename to active.json, and retain the aside until a verified later startup
 *
 * A marker exists only after step 4 completed, and step 4 only runs on a fully verified, self-tested set,
 * so no crash can leave a marker without a complete directory or a half-filled directory behind a marker.
 * A crash between 4 and 5 leaves a complete but unmarked directory; startup never activates it. An explicit
 * repair/resume plan must verify and self-test it again before promotion.
 * Cancel is checked before the self-test, before activation, after the marker switch and before 'ready'.
 *
 * State and events carry component ids, byte counts and error kinds only. No path, transcript, audio or
 * user text ever enters a state, an event or a log line.
 *
 * Directory, marker and activation steps live in engine-fs.ts and engine-install.ts. This file owns the
 * queue, pause/cancel and the public factory. Behavior is the same as before the split.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_TIMING, availableBytesAtPath, pathExists as exists, type DownloadDeps } from './download'
import { SpeechPackError } from './errors'
import {
  SELF_TEST_FIXTURE,
  SPEECH_PACK_COMPONENTS,
  componentBytes,
  type SpeechPackComponent,
  type SpeechPackComponentId
} from './manifest'
import { componentManifestIdentity } from './resolver'
import { assertSpeechPackActivationAuthorized, assertSpeechPackTransferAuthorized } from './activation-authority'
import { createSpeechPackStateEvents, type SpeechPackState } from './state-events'
import { SpeechPackOperationQueue } from './operation-queue'
import { evictGuarded, type SpeechPackEvictResult } from '../offload/evict-pack'
import { removeTreeSettling, sweepAside } from '../offload/fs-evict'
import { createEngineFilesystem } from './engine-fs'
import { createEngineInstaller } from './engine-install'
import {
  DISK_HEADROOM_BYTES,
  EMIT_INTERVAL_MS,
  SimulatedActivationProcessStop,
  type ActivationStep,
  type SpeechPackEngine,
  type SpeechPackEngineOptions
} from './engine-types'

export {
  DISK_HEADROOM_BYTES,
  EMIT_INTERVAL_MS,
  type ActivationStep,
  type SpeechPackEngine,
  type SpeechPackEngineOptions,
  type SpeechPackState
} from './engine-types'

export function createSpeechPackEngine(options: SpeechPackEngineOptions): SpeechPackEngine {
  const components = options.components ?? SPEECH_PACK_COMPONENTS
  const byId = new Map(components.map((c) => [c.id, c]))
  const deps: DownloadDeps = {
    fetch: options.fetch ?? globalThis.fetch,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    random: options.random ?? Math.random,
    timing: { ...DEFAULT_TIMING, ...options.timing },
    openFile: options.openFile
  }
  const freeBytes = options.freeBytes ?? availableBytesAtPath
  const interval = options.emitIntervalMs ?? EMIT_INTERVAL_MS
  const { rootDir } = options
  const fixture = options.fixture ?? SELF_TEST_FIXTURE

  const assertAuthorized = (c: SpeechPackComponent, signal: AbortSignal): void =>
    assertSpeechPackTransferAuthorized(c.id, signal, options.authorizeTransfer)
  const assertActivationAuthorized = (c: SpeechPackComponent, signal: AbortSignal): Promise<void> =>
    assertSpeechPackActivationAuthorized(c.id, signal, options.authorizeTransfer, options.authorizeActivation)

  const stateEvents = createSpeechPackStateEvents(
    components.map((component) => component.id),
    interval
  )
  const { states, set } = stateEvents
  const forcedRepairs = new Set<SpeechPackComponentId>()
  const controllers = new Map<SpeechPackComponentId, AbortController>()
  const cancelRequested = new Set<SpeechPackComponentId>()
  const cleanups = new Map<SpeechPackComponentId, Promise<void>>()
  const evicting = new Set<SpeechPackComponentId>()
  const jobs = new SpeechPackOperationQueue<SpeechPackComponentId>((job) => run(job, forcedRepairs.delete(job.id)))

  async function activationStep(step: ActivationStep): Promise<void> {
    try {
      await options.onActivationStep?.(step)
    } catch {
      // This test seam represents abrupt process death. Do not run the rollback a real process could not run.
      throw new SimulatedActivationProcessStop()
    }
  }

  const filesystem = createEngineFilesystem({
    rootDir,
    assertActivationAuthorized,
    assertAuthorized,
    activationStep,
    authorizeRollback: options.authorizeRollback,
    authorizeRollbackCurrent: options.authorizeRollbackCurrent
  })
  const { prepareComponentPaths, finalDir, readMarkerSnapshot, dirVerified, removeAsideDirs } = filesystem
  const { install } = createEngineInstaller({
    fs: filesystem,
    options,
    deps,
    freeBytes,
    fixture,
    rootDir,
    set,
    assertAuthorized,
    assertActivationAuthorized,
    activationStep
  })
  const ignore = (): undefined => undefined

  const evict = (id: SpeechPackComponentId): Promise<SpeechPackEvictResult> =>
    evictGuarded({
      rootDir,
      id,
      known: byId.has(id),
      running:
        jobs.isRunning(id) ||
        ['queued', 'downloading', 'verifying', 'self-testing'].includes(states.get(id)?.status ?? ''),
      inProgress: evicting,
      onEvicted: () => set(id, { status: 'not-installed' })
    })

  async function initialise(): Promise<void> {
    for (const c of components) {
      try {
        await prepareComponentPaths(c)
      } catch {
        continue
      }
      await sweepAside(join(rootDir, '.staging', c.id), 'evict-')
      const dir = finalDir(c)
      let marker = await readMarkerSnapshot(c, true)
      if (!(await exists(dir))) {
        continue
      }
      if (!(await dirVerified(c, dir))) continue
      const alreadyActivated =
        marker?.marker.version === c.version && marker.marker.manifestIdentity === componentManifestIdentity(c)
      if (!alreadyActivated) continue
      set(c.id, { status: 'ready' }, !alreadyActivated)
      // Keep the old complete directory until a verified current directory and its marker both exist.
      await removeAsideDirs(c)
    }
  }

  async function run(job: { id: SpeechPackComponentId; transaction: symbol }, forceRepair: boolean): Promise<void> {
    const { id, transaction } = job
    const c = byId.get(id) as SpeechPackComponent
    const controller = new AbortController()
    controllers.set(id, controller)
    set(id, { status: 'downloading', bytesDone: 0, bytesTotal: componentBytes(c) })
    try {
      // A cancel of this pack's previous run may still be deleting its staging directory.
      await cleanups.get(id)
      await install(c, controller.signal, forceRepair, transaction)
    } catch (err) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 'cancel' || cancelRequested.has(id)) {
          await removeTreeSettling(join(rootDir, '.staging', c.id), deps.sleep)
          set(id, { status: 'error', kind: 'cancelled' })
        } else {
          set(id, { status: 'paused' })
        }
      } else if (err instanceof SpeechPackError) {
        set(id, { status: 'error', kind: err.kind, requiredBytes: err.requiredBytes, freeBytes: err.freeBytes })
      } else {
        set(id, { status: 'error', kind: 'http' })
      }
    } finally {
      controllers.delete(id)
      cancelRequested.delete(id)
      try {
        options.onTransactionSettled?.(id, transaction)
      } catch {
        // Transaction cleanup cannot change the terminal engine result.
      }
    }
  }

  return {
    initialise,
    getState: (id) => states.get(id) as SpeechPackState,
    states: () => Object.fromEntries(states) as Record<SpeechPackComponentId, SpeechPackState>,
    subscribe: stateEvents.subscribe,
    enqueue(ids, selected, transaction = Symbol('speech-pack-transaction')) {
      const ordered = selected && ids.includes(selected) ? [selected, ...ids.filter((id) => id !== selected)] : [...ids]
      for (const id of ordered) {
        const status = states.get(id)?.status
        // One install per component at a time; a pack that is ready or already moving is left alone.
        if (!status || status === 'ready' || jobs.isRunning(id) || evicting.has(id)) continue
        if (status === 'queued' && id !== selected) continue
        jobs.remove(id)
        forcedRepairs.delete(id)
        const job = { id, transaction }
        set(id, { status: 'queued' })
        jobs.enqueue(job, id === selected)
      }
    },
    repair(id, transaction = Symbol('speech-pack-repair')) {
      const status = states.get(id)?.status
      if (!status || jobs.isRunning(id) || status === 'queued' || evicting.has(id)) return
      jobs.remove(id)
      forcedRepairs.add(id)
      set(id, { status: 'queued' })
      jobs.enqueue({ id, transaction }, true)
    },
    pause(id) {
      const status = states.get(id)?.status
      if (status === 'queued') {
        const job = jobs.remove(id)
        set(id, { status: 'paused' })
        if (job) options.onTransactionSettled?.(id, job.transaction)
      } else if (jobs.isRunning(id)) controllers.get(id)?.abort('pause')
    },
    cancel(id) {
      const status = states.get(id)?.status
      if (jobs.isRunning(id)) {
        // A cancel that lands after a pause (the abort reason is already 'pause') must still drop the partial.
        cancelRequested.add(id)
        controllers.get(id)?.abort('cancel')
      } else if (status === 'queued' || status === 'paused') {
        const job = jobs.remove(id)
        cleanups.set(id, rm(join(rootDir, '.staging', id), { recursive: true, force: true }).catch(ignore))
        set(id, { status: 'error', kind: 'cancelled' })
        if (job) options.onTransactionSettled?.(id, job.transaction)
      }
    },
    whenIdle: () => jobs.whenIdle(),
    evict
  }
}
