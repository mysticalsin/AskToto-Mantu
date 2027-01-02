/**
 * Hardware-aware downloader and auto-provisioner for sherpa-onnx int8 Whisper tiers.
 *
 * Models live under <userData>/whisper-sherpa/<tier-id>/ and are verified by exact byte size
 * and SHA-256 digest before atomic rename. Disk headroom is checked before any network transfer.
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs'
import { rename, rm, stat } from 'node:fs/promises'

async function renameWithRetry(from: string, to: string, maxAttempts = 4): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if ((code === 'EPERM' || code === 'EBUSY') && attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)))
        continue
      }
      throw err
    }
  }
}

async function atomicReplace(partial: string, dest: string): Promise<void> {
  try {
    await renameWithRetry(partial, dest)
  } catch {
    const backup = `${dest}.bak.${process.pid}`
    let movedBackup = false
    try {
      await renameWithRetry(dest, backup)
      movedBackup = true
    } catch {
      /* destination did not exist */
    }
    try {
      await renameWithRetry(partial, dest)
      if (movedBackup) await rm(backup, { force: true }).catch(() => undefined)
    } catch (err) {
      if (movedBackup) await renameWithRetry(backup, dest).catch(() => undefined)
      throw err
    }
  }
}
import { cpus, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import { appFetch } from './net/app-request'
import { isNetworkFailure } from '@shared/bundle-response'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  WHISPER_DEVICE_TIERS,
  WHISPER_TIER_PRIORITY,
  WHISPER_TIER_TURBO_RUNTIME_FLOOR_BYTES,
  recommendWhisperDeviceTier,
  whisperTierFileUrl,
  type DeviceHardwareSpecs,
  type WhisperDeviceModelStatus,
  type WhisperDeviceTierId,
  type WhisperDeviceTierSpec,
  type WhisperDeviceTierState,
  type WhisperTierFile
} from '@shared/whisper-device-tier'
import { availableMemoryGB, refreshVmStatReading } from './llm/available-memory'
import { bytesOnDisk, continuesPart, openResumablePart, proxyFetch } from './resumable-part'
import { packagedParakeetRuntimeAvailable } from './features/components/speech-pack/package-runtime-state'
import { hostAllowed } from './net/egress-policy'
import { chosenTierFirst, readChosenTier } from './speech-chosen-tier'
import { SPEECH_DOWNLOADS_BLOCKED, speechDownloadsBlockedNow } from './speech-downloads-blocked'
import * as storeMod from './store'
import * as loggerMod from './logger'
import { parakeetRelease, type WhisperSherpaFiles } from './parakeet'
import { sha256OfFile } from './infra/storage/file-digest'

const DISK_HEADROOM_BYTES = 512 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const GIB = 1024 ** 3
const HUGGINGFACE_HOST = 'huggingface.co'
const USER_REMOVED_MARKER = '.user-removed'

export interface WhisperTierProgress {
  tierId: WhisperDeviceTierId
  progress: number
  bytesDone: number
  bytesTotal: number
}

export interface InstalledWhisperTier {
  tier: WhisperDeviceTierSpec
  files: WhisperSherpaFiles
}

export type WhisperTierAuditEvent =
  | 'asr.whisper_tier.install_started'
  | 'asr.whisper_tier.ready'
  | 'asr.whisper_tier.removed'

export interface WhisperProvisionerDeps {
  rootDir: () => string
  tiers?: Readonly<Record<WhisperDeviceTierId, WhisperDeviceTierSpec>>
  readSpecs: (refreshMemory: boolean) => Promise<DeviceHardwareSpecs>
  runtimeAvailable: () => Promise<boolean>
  isCloudOnly: () => boolean
  /** Why the company allows no download now: `localSpeechPack: blocked`, or a policy that cannot be verified. */
  downloadsBlocked?: () => boolean | string | Promise<boolean | string>
  egressAllowed: (host: string) => boolean
  selectedEngine: () => string
  fetchImpl: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>
  releaseHost: () => Promise<void>
  audit: (event: WhisperTierAuditEvent, data: Record<string, unknown>) => void
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

const SAVE_ERROR = 'Could not save the Whisper model on this device.'
const CONNECTION_ERROR = 'The Whisper model could not be downloaded. Check the connection and try again.'
const GENERIC_ERROR = 'The Whisper model could not be downloaded. Try again.'
const VERIFY_ERROR = 'The downloaded Whisper model did not verify.'

/** Sanitized error message safe for UI display (never leaks local filesystem paths). */
export function whisperDeviceUserError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.startsWith('Not enough free disk space')) return text.replaceAll('\u2014', '.')
  const http = text.match(/\bHTTP (\d{3})\b/)
  if (http) return `The Whisper model could not be downloaded (HTTP ${http[1]}). Try again.`
  if (/stalled|timeout/i.test(text)) return CONNECTION_ERROR
  if (/sha256|did not verify|expected /i.test(text)) return VERIFY_ERROR
  const leaked = /\/Users|\\Users|Application Support|[A-Za-z]:\\/.test(text)
  if (leaked && /\b(ENOENT|EACCES|EPERM|ENOSPC|EIO)\b/.test(text)) return SAVE_ERROR
  if (isNetworkFailure(text) || /network|offline/i.test(text)) return CONNECTION_ERROR
  if (leaked || /[\\/]/.test(text)) return GENERIC_ERROR
  return text.length > 0 && text.length <= 240 ? text : GENERIC_ERROR
}

function nearestExistingDir(target: string): string {
  let cur = target
  for (let depth = 0; depth < 16; depth += 1) {
    if (existsSync(cur)) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return cur
}

export function readFreeDiskBytes(targetDir: string): number | null {
  try {
    const dir = nearestExistingDir(targetDir)
    const fs = statfsSync(dir)
    const free = Number(fs.bavail) * Number(fs.bsize)
    return Number.isFinite(free) && free >= 0 ? free : null
  } catch {
    return null
  }
}

function abortedError(signal: AbortSignal): Error {
  const reason = signal.reason
  return reason instanceof Error ? reason : new Error('cancelled')
}

function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>> {
  if (signal.aborted) return Promise.reject(abortedError(signal))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortedError(signal))
      void reader.cancel().catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort)
        resolve(result)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error('cancelled'))
      }
    )
  })
}

export function createWhisperDeviceProvisioner(deps: WhisperProvisionerDeps) {
  const tiers = deps.tiers ?? WHISPER_DEVICE_TIERS
  const verifiedCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()
  const verifyingInFlight = new Map<string, Promise<boolean>>()
  let status: WhisperDeviceModelStatus = 'idle'
  let progress = 0
  let bytesDone = 0
  let bytesTotal = 0
  let activeDownloadTierId: WhisperDeviceTierId | null = null
  let lastError: string | undefined
  let inFlight: Promise<InstalledWhisperTier | null> | null = null
  let stopDownload: AbortController | null = null
  let memoryRefreshedOnce = false

  function tierDir(tierId: WhisperDeviceTierId): string {
    return join(deps.rootDir(), tierId)
  }

  function markerPath(): string {
    return join(deps.rootDir(), USER_REMOVED_MARKER)
  }

  function isUserRemoved(): boolean {
    try {
      return existsSync(markerPath())
    } catch {
      return false
    }
  }

  function setUserRemoved(removed: boolean): void {
    try {
      const path = markerPath()
      if (removed) {
        mkdirSync(deps.rootDir(), { recursive: true })
        writeFileSync(path, '1\n', 'utf8')
      } else {
        rmSync(path, { force: true })
      }
    } catch {
      /* best-effort marker */
    }
  }

  function filesForTier(spec: WhisperDeviceTierSpec): WhisperSherpaFiles {
    const dir = tierDir(spec.id)
    return {
      encoder: join(dir, spec.encoderFile),
      decoder: join(dir, spec.decoderFile),
      tokens: join(dir, spec.tokensFile)
    }
  }

  async function verifyFile(path: string, spec: WhisperTierFile): Promise<boolean> {
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(path)
    } catch {
      verifiedCache.delete(path)
      return false
    }
    if (st.size !== spec.bytes) {
      verifiedCache.delete(path)
      return false
    }
    const cached = verifiedCache.get(path)
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.sha256 === spec.sha256) {
      return true
    }
    const flightKey = `${path}:${st.size}:${st.mtimeMs}:${spec.sha256}`
    const pending = verifyingInFlight.get(flightKey)
    if (pending) return pending
    const task = (async (): Promise<boolean> => {
      try {
        const digest = await sha256OfFile(path)
        if (digest !== spec.sha256) {
          verifiedCache.delete(path)
          return false
        }
        verifiedCache.set(path, { size: st.size, mtimeMs: st.mtimeMs, sha256: digest })
        return true
      } catch {
        verifiedCache.delete(path)
        return false
      }
    })().finally(() => {
      if (verifyingInFlight.get(flightKey) === task) verifyingInFlight.delete(flightKey)
    })
    verifyingInFlight.set(flightKey, task)
    return task
  }

  async function isTierVerified(tierId: WhisperDeviceTierId): Promise<boolean> {
    const spec = tiers[tierId]
    const dir = tierDir(tierId)
    for (const file of spec.files) {
      if (!(await verifyFile(join(dir, file.filename), file))) return false
    }
    return true
  }

  async function listInstalledTiers(): Promise<WhisperDeviceTierId[]> {
    const found: WhisperDeviceTierId[] = []
    for (const tierId of WHISPER_TIER_PRIORITY) {
      if (await isTierVerified(tierId)) found.push(tierId)
    }
    return chosenTierFirst(found, deps.rootDir())
  }

  async function readSpecsFreshIfNeeded(): Promise<DeviceHardwareSpecs> {
    const refresh = !memoryRefreshedOnce
    memoryRefreshedOnce = true
    return deps.readSpecs(refresh)
  }

  function selectBestFromInstalled(
    installed: WhisperDeviceTierId[],
    specs: DeviceHardwareSpecs
  ): InstalledWhisperTier | null {
    if (installed.length === 0) return null
    let chosen: WhisperDeviceTierId = installed[0]
    if (
      chosen === 'whisper-turbo' &&
      specs.availableMemoryBytes > 0 &&
      specs.availableMemoryBytes < WHISPER_TIER_TURBO_RUNTIME_FLOOR_BYTES
    ) {
      const fallback = installed.find((id) => id !== 'whisper-turbo')
      if (fallback) chosen = fallback
    }
    const spec = tiers[chosen]
    return { tier: spec, files: filesForTier(spec) }
  }

  /**
   * Returns the highest-quality verified installed tier safe for current available RAM.
   * If whisper-turbo is installed but available RAM drops below 3 GB and a smaller tier is on disk,
   * selects the smaller installed tier; otherwise loads the verified installed model.
   */
  async function bestInstalledWhisperTier(): Promise<InstalledWhisperTier | null> {
    if (deps.isCloudOnly() || !(await deps.runtimeAvailable())) return null
    const installed = await listInstalledTiers()
    if (installed.length === 0) return null
    const specs = await readSpecsFreshIfNeeded()
    return selectBestFromInstalled(installed, specs)
  }

  function assertDiskHeadroom(bytes: number, freeDiskBytes: number | null): void {
    if (freeDiskBytes === null) return
    const needed = bytes + DISK_HEADROOM_BYTES
    if (freeDiskBytes >= needed) return
    const gb = (n: number): string => `${(n / 1e9).toFixed(1)} GB`
    throw new Error(
      `Not enough free disk space for the Whisper model. Needs ${gb(needed)} ` +
        `(${gb(bytes)} of model files plus ${gb(DISK_HEADROOM_BYTES)} of headroom) but only ` +
        `${gb(freeDiskBytes)} is available. Free up space and try again.`
    )
  }

  async function downloadOne(
    spec: WhisperDeviceTierSpec,
    file: WhisperTierFile,
    dest: string,
    onChunk: (n: number) => void,
    parent: AbortSignal
  ): Promise<void> {
    parent.throwIfAborted()
    mkdirSync(dirname(dest), { recursive: true })
    const partial = `${dest}.part`
    const resume = await openResumablePart(partial, file.bytes)

    const ctrl = new AbortController()
    const stopParent = (): void => {
      if (!ctrl.signal.aborted) ctrl.abort(parent.reason ?? new Error('cancelled'))
    }
    if (parent.aborted) stopParent()
    else parent.addEventListener('abort', stopParent, { once: true })

    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (ms: number, why: string): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => ctrl.abort(new Error(why)), ms)
    }
    arm(REQUEST_TIMEOUT_MS, `${file.filename}: request timeout`)

    let outputClosed: Promise<void> | undefined
    try {
      const url = whisperTierFileUrl(spec, file)
      const res = await deps.fetchImpl(url, { signal: ctrl.signal, headers: resume.headers })
      if (ctrl.signal.aborted) throw abortedError(ctrl.signal)
      if (!res.ok) throw new Error(`${file.filename}: HTTP ${res.status}`)
      const appending = await continuesPart(res, resume)
      const kept = appending ? resume.have : 0
      const header = res.headers.get('content-length')
      const declared = header === null ? Number.NaN : Number(header)
      if (Number.isFinite(declared) && declared !== file.bytes - kept) {
        const error = new Error(`${file.filename}: server declared ${declared} bytes, expected ${file.bytes}`)
        ctrl.abort(error)
        await res.body?.cancel(error).catch(() => undefined)
        throw error
      }
      if (!res.body) throw new Error(`${file.filename}: response carried no body`)

      const reader = res.body.getReader()
      const hash = appending ? resume.hash : createHash('sha256')
      let receivedBytes = kept
      if (kept) onChunk(kept)
      const writer = createWriteStream(partial, { flags: appending ? 'a' : 'w', autoClose: true, emitClose: true })
      outputClosed = new Promise<void>((resolve) => writer.once('close', resolve))
      arm(IDLE_TIMEOUT_MS, `${file.filename}: stalled mid-download`)

      await pipeline(
        (async function* () {
          try {
            for (;;) {
              const { done, value } = await readChunk(reader, ctrl.signal)
              if (done) break
              if (value && value.byteLength > 0) {
                receivedBytes += value.byteLength
                if (receivedBytes > file.bytes) {
                  throw new Error(`${file.filename}: expected ${file.bytes} bytes, received more`)
                }
                hash.update(value)
                onChunk(value.byteLength)
                arm(IDLE_TIMEOUT_MS, `${file.filename}: stalled mid-download`)
                yield value
              }
            }
          } finally {
            reader.releaseLock()
          }
        })(),
        writer
      )
      await outputClosed
      outputClosed = undefined

      if (ctrl.signal.aborted) throw abortedError(ctrl.signal)
      if (receivedBytes !== file.bytes) {
        throw new Error(`${file.filename}: expected ${file.bytes} bytes, received ${receivedBytes}`)
      }
      const digest = hash.digest('hex')
      if (digest !== file.sha256) {
        await rm(partial, { force: true }).catch(() => undefined)
        throw new Error(`${file.filename}: sha256 did not verify`)
      }
      await atomicReplace(partial, dest)
      const st = await stat(dest)
      verifiedCache.set(dest, { size: st.size, mtimeMs: st.mtimeMs, sha256: digest })
    } catch (error) {
      // What arrived stays for the next try; bytes that cannot be right are dropped when it opens.
      if (outputClosed) await outputClosed.catch(() => undefined)
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      parent.removeEventListener('abort', stopParent)
    }
  }

  async function installTier(
    options: { onProgress?: (p: WhisperTierProgress) => void; explicit?: boolean } = {}
  ): Promise<InstalledWhisperTier | null> {
    if (inFlight) return inFlight

    const controller = new AbortController()
    stopDownload = controller
    activeDownloadTierId = options.explicit ? null : 'whisper-base' // kept after a failure: the error is this size's

    const run = (async (): Promise<InstalledWhisperTier | null> => {
      try {
        if (controller.signal.aborted) return null
        if (!(await deps.runtimeAvailable())) {
          if (controller.signal.aborted) return null
          status = 'unavailable'
          lastError = 'The on-device Whisper runtime is not configured for this install.'
          return null
        }
        if (controller.signal.aborted) return null
        if (deps.isCloudOnly()) {
          status = 'unavailable'
          lastError = 'On-device Whisper downloads are disabled by organization policy.'
          return null
        }
        if (!deps.egressAllowed(HUGGINGFACE_HOST)) {
          status = 'error'
          lastError = 'Model downloads from huggingface.co are blocked by network egress policy.'
          return null
        }

        if (options.explicit) setUserRemoved(false)

        const specs = await readSpecsFreshIfNeeded()
        if (controller.signal.aborted) return null
        // By itself Métis fetches the one model Settings marks as picked: Base. A larger size is the person's own pick.
        const spec = tiers[options.explicit ? recommendWhisperDeviceTier(specs).tierId : 'whisper-base']
        activeDownloadTierId = spec.id

        if (await isTierVerified(spec.id)) {
          if (controller.signal.aborted) return null
          status = 'ready'
          progress = 1
          bytesDone = spec.totalBytes
          bytesTotal = spec.totalBytes
          lastError = undefined
          return { tier: spec, files: filesForTier(spec) }
        }
        if (controller.signal.aborted) return null
        const blocked = await deps.downloadsBlocked?.()
        const kept = await bytesOnDisk(tierDir(spec.id), spec.files)
        if (controller.signal.aborted) return null
        if (blocked) {
          status = 'error'
          lastError = typeof blocked === 'string' ? blocked : SPEECH_DOWNLOADS_BLOCKED
          return null
        }

        try {
          assertDiskHeadroom(spec.totalBytes - kept, specs.freeDiskBytes ?? null)
        } catch (error) {
          status = 'error'
          lastError = whisperDeviceUserError(error)
          throw error
        }

        status = 'downloading'
        lastError = undefined
        bytesTotal = spec.totalBytes
        bytesDone = 0
        progress = 0

        deps.audit('asr.whisper_tier.install_started', { tierId: spec.id, bytes: spec.totalBytes })
        deps.log.info(`[whisper-tier] downloading ${spec.id} (${spec.totalBytes} bytes)`)

        const dir = tierDir(spec.id)
        let completedBytes = 0
        try {
          for (const file of spec.files) {
            if (controller.signal.aborted) throw abortedError(controller.signal)
            const dest = join(dir, file.filename)
            if (await verifyFile(dest, file)) {
              completedBytes += file.bytes
              bytesDone = completedBytes
              progress = Math.min(1, bytesDone / Math.max(1, bytesTotal))
              options.onProgress?.({ tierId: spec.id, progress, bytesDone, bytesTotal })
              continue
            }
            await downloadOne(
              spec,
              file,
              dest,
              (chunkBytes) => {
                completedBytes += chunkBytes
                bytesDone = Math.min(bytesTotal, completedBytes)
                progress = Math.min(1, bytesDone / Math.max(1, bytesTotal))
                options.onProgress?.({ tierId: spec.id, progress, bytesDone, bytesTotal })
              },
              controller.signal
            )
          }
          if (controller.signal.aborted) throw abortedError(controller.signal)
          status = 'ready'
          progress = 1
          bytesDone = spec.totalBytes
          lastError = undefined
          deps.audit('asr.whisper_tier.ready', { tierId: spec.id })
          return { tier: spec, files: filesForTier(spec) }
        } catch (error) {
          if (controller.signal.aborted && isUserRemoved()) {
            status = 'idle'
            progress = 0
            bytesDone = 0
            lastError = undefined
            return null
          }
          const message = whisperDeviceUserError(error)
          status = 'error'
          lastError = message
          deps.log.warn(`[whisper-tier] download failed for ${spec.id}:`, message)
          throw new Error(message)
        }
      } finally {
        if (stopDownload === controller) stopDownload = null
      }
    })()

    const task = run.finally(() => {
      if (inFlight === task) inFlight = null
    })
    inFlight = task
    return task
  }

  async function ensureBestWhisperForDevice(
    options: { onProgress?: (p: WhisperTierProgress) => void; explicit?: boolean } = {}
  ): Promise<InstalledWhisperTier | null> {
    if (!options.explicit) {
      const existing = await bestInstalledWhisperTier()
      if (existing) return existing
    }
    return installTier(options)
  }

  async function maybeAutoInstallBestWhisperForDevice(
    options: { resetUserRemoved?: boolean } = {}
  ): Promise<InstalledWhisperTier | null> {
    if (deps.selectedEngine() !== 'whisper') return null
    if (options.resetUserRemoved) setUserRemoved(false)
    // A size the person picked is never followed by a second, automatic download.
    if (isUserRemoved() || (await readChosenTier(deps.rootDir()))) return null
    if (!(await deps.runtimeAvailable())) return null
    if (deps.isCloudOnly()) return null
    // A size already here and usable is enough: an earlier version may have installed a larger one by itself.
    const existing = await bestInstalledWhisperTier()
    if (existing) return existing
    // A blocked host is left to installTier, which records why; a silent return read as "still downloading".
    try {
      return await installTier({ explicit: false })
    } catch (error) {
      deps.log.warn('[whisper-tier] auto-install skipped:', whisperDeviceUserError(error))
      return null
    }
  }

  /** Stop on a model card: what arrived stays for the next try, and nothing restarts it by itself. */
  function stopWhisperDownload(): void {
    setUserRemoved(true)
    stopDownload?.abort(new Error('stopped'))
  }

  async function removeWhisperDeviceModels(): Promise<void> {
    setUserRemoved(true)
    stopDownload?.abort(new Error('removed'))
    stopDownload = null
    const pending = inFlight
    if (pending) {
      await pending.catch(() => undefined)
    }
    await deps.releaseHost().catch(() => undefined)
    const removed: WhisperDeviceTierId[] = []
    for (const tierId of WHISPER_TIER_PRIORITY) {
      const dir = tierDir(tierId)
      if (existsSync(dir)) {
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        removed.push(tierId)
      }
    }
    verifiedCache.clear()
    verifyingInFlight.clear()
    status = 'idle'
    progress = 0
    bytesDone = 0
    bytesTotal = 0
    lastError = undefined
    deps.audit('asr.whisper_tier.removed', { tiers: removed })
  }

  async function getWhisperDeviceTierState(): Promise<WhisperDeviceTierState> {
    const runtimeOk = await deps.runtimeAvailable()
    const cloudOnly = deps.isCloudOnly()
    const available = runtimeOk && !cloudOnly
    const specs = await readSpecsFreshIfNeeded()
    const rec = recommendWhisperDeviceTier(specs)
    const installedList = await listInstalledTiers()
    const installedTierId = installedList[0] ?? null
    const best = available ? selectBestFromInstalled(installedList, specs) : null
    const activeTierId = best?.tier.id ?? null
    const removed = isUserRemoved()

    if (!available) {
      return {
        status: 'unavailable',
        ready: false,
        available: false,
        recommendedTierId: rec.tierId,
        installedTierId,
        activeTierId,
        label: rec.spec.label,
        bytesTotal: rec.spec.totalBytes,
        bytesDone: 0,
        progress: 0,
        ramGB: rec.ramGB,
        cpuCores: rec.cpuCores,
        platform: specs.platform,
        arch: specs.arch,
        userRemoved: removed,
        ...(lastError ? { error: lastError } : {})
      }
    }

    if (inFlight && status === 'downloading') {
      const dlSpec = tiers[activeDownloadTierId ?? rec.tierId]
      return {
        status: 'downloading',
        ready: best !== null,
        available: true,
        recommendedTierId: rec.tierId,
        installedTierId,
        activeTierId,
        label: dlSpec.label,
        bytesTotal: bytesTotal || dlSpec.totalBytes,
        bytesDone,
        progress,
        ramGB: rec.ramGB,
        cpuCores: rec.cpuCores,
        platform: specs.platform,
        arch: specs.arch,
        userRemoved: false
      }
    }

    if (best) {
      return {
        status: 'ready',
        ready: true,
        available: true,
        recommendedTierId: rec.tierId,
        installedTierId,
        activeTierId: best.tier.id,
        label: best.tier.label,
        bytesTotal: best.tier.totalBytes,
        bytesDone: best.tier.totalBytes,
        progress: 1,
        ramGB: rec.ramGB,
        cpuCores: rec.cpuCores,
        platform: specs.platform,
        arch: specs.arch,
        userRemoved: false
      }
    }

    const effectiveStatus: WhisperDeviceModelStatus = status === 'error' ? 'error' : 'idle'
    return {
      status: effectiveStatus,
      ready: false,
      available: true,
      recommendedTierId: rec.tierId,
      installedTierId: null,
      activeTierId: null,
      label: tiers[(status === 'error' && activeDownloadTierId) || rec.tierId].label,
      bytesTotal: tiers[(status === 'error' && activeDownloadTierId) || rec.tierId].totalBytes,
      bytesDone: 0,
      progress: 0,
      ramGB: rec.ramGB,
      cpuCores: rec.cpuCores,
      platform: specs.platform,
      arch: specs.arch,
      userRemoved: removed,
      ...(effectiveStatus === 'error' && lastError ? { error: lastError } : {})
    }
  }

  return {
    bestInstalledWhisperTier,
    ensureBestWhisperForDevice,
    installRecommendedWhisperTier: installTier,
    maybeAutoInstallBestWhisperForDevice,
    stopWhisperDownload,
    removeWhisperDeviceModels,
    getWhisperDeviceTierState
  }
}

export function whisperSherpaRoot(): string {
  return join(app.getPath('userData'), 'whisper-sherpa')
}

async function readDefaultDeviceSpecs(refreshMemory: boolean): Promise<DeviceHardwareSpecs> {
  if (refreshMemory && process.platform === 'darwin') {
    await refreshVmStatReading().catch(() => undefined)
  }
  const availBytes = Math.round(availableMemoryGB(process.platform) * GIB)
  return {
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: availBytes,
    cpuCores: cpus().length,
    arch: process.arch,
    platform: process.platform,
    freeDiskBytes: readFreeDiskBytes(whisperSherpaRoot())
  }
}

const defaultProvisioner = createWhisperDeviceProvisioner({
  rootDir: whisperSherpaRoot,
  readSpecs: readDefaultDeviceSpecs,
  runtimeAvailable: packagedParakeetRuntimeAvailable,
  isCloudOnly: () => isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings?.().enterpriseLive ?? {})),
  downloadsBlocked: speechDownloadsBlockedNow,
  egressAllowed: (host) => hostAllowed(host, storeMod.getEgressAllowlist?.() ?? null),
  selectedEngine: () => storeMod.getSettings?.().asrEngine ?? 'parakeet',
  fetchImpl: proxyFetch((url, init) => appFetch(url, init)),
  releaseHost: parakeetRelease,
  audit: (event, data) => loggerMod.auditLog?.(event, data),
  log: loggerMod.mainLog
})

export const bestInstalledWhisperTier = (): Promise<InstalledWhisperTier | null> =>
  defaultProvisioner.bestInstalledWhisperTier()
export const ensureBestWhisperForDevice = (options?: {
  onProgress?: (p: WhisperTierProgress) => void
  explicit?: boolean
}): Promise<InstalledWhisperTier | null> => defaultProvisioner.ensureBestWhisperForDevice(options)
export const installRecommendedWhisperTier = (options?: {
  onProgress?: (p: WhisperTierProgress) => void
  explicit?: boolean
}): Promise<InstalledWhisperTier | null> => defaultProvisioner.installRecommendedWhisperTier(options)
export const maybeAutoInstallBestWhisperForDevice = (options?: {
  resetUserRemoved?: boolean
}): Promise<InstalledWhisperTier | null> => defaultProvisioner.maybeAutoInstallBestWhisperForDevice(options)
export const stopWhisperDownload = (): void => defaultProvisioner.stopWhisperDownload()
export const removeWhisperDeviceModels = (): Promise<void> => defaultProvisioner.removeWhisperDeviceModels()
export const getWhisperDeviceTierState = (): Promise<WhisperDeviceTierState> =>
  defaultProvisioner.getWhisperDeviceTierState()
