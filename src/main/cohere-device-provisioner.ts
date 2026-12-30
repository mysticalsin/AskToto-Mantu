/**
 * Hardware-aware downloader, verifier, and runtime admission manager for Cohere Transcribe 2
 * (`sherpa-onnx` INT8, Apache-2.0, 14 languages).
 *
 * Models live under `<userData>/cohere-sherpa/<tier-id>/` and are verified by exact byte size
 * and SHA-256 digest before atomic rename. Uses async fs/promises exclusively so Electron's
 * main thread never blocks on disk I/O.
 */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { appFetch } from './net/app-request'
import { isNetworkFailure } from '@shared/bundle-response'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  COHERE_DEVICE_TIERS,
  COHERE_MIN_DISK_BYTES,
  COHERE_TIER_PRIORITY,
  cohereTierFileUrl,
  evaluateCohereHardware,
  type CohereDeviceHardwareSpecs,
  type CohereDeviceModelStatus,
  type CohereDeviceState,
  type CohereDeviceTierId,
  type CohereDeviceTierSpec,
  type CohereTierFile
} from '@shared/cohere-device-tier'
import { bytesOnDisk, continuesPart, openResumablePart, proxyFetch } from './resumable-part'
import { packagedParakeetRuntimeAvailable } from './features/components/speech-pack/package-runtime-state'
import { availableMemoryGB, refreshVmStatReading } from './llm/available-memory'
import * as loggerMod from './logger'
import { hostAllowed } from './net/egress-policy'
import { parakeetRelease, type CohereSherpaFiles } from './parakeet'
import { SPEECH_DOWNLOADS_BLOCKED, speechDownloadsBlockedNow } from './speech-downloads-blocked'
import * as storeMod from './store'
import { readFreeDiskBytes } from './whisper-device-provisioner'
import { sha256OfFile } from './infra/storage/file-digest'

const GIB = 1024 ** 3
const DISK_HEADROOM_BYTES = 512 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const HUGGINGFACE_HOST = 'huggingface.co'
const USER_REMOVED_MARKER = '.user-removed'

export interface InstalledCohereTier {
  tier: CohereDeviceTierSpec
  files: CohereSherpaFiles
}

export interface CohereProvisionerDeps {
  rootDir: () => string
  tiers?: Readonly<Record<CohereDeviceTierId, CohereDeviceTierSpec>>
  readSpecs: (refreshMemory: boolean) => Promise<CohereDeviceHardwareSpecs>
  runtimeAvailable: () => Promise<boolean>
  isCloudOnly: () => boolean
  /** Why the company allows no download now: `localSpeechPack: blocked`, or a policy that cannot be verified. */
  downloadsBlocked?: () => boolean | string | Promise<boolean | string>
  egressAllowed: (host: string) => boolean
  selectedEngine: () => string
  fetchImpl: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>
  releaseHost: () => Promise<void>
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

const SAVE_ERROR = 'Could not save the Cohere Transcribe 2 model on this device.'
const CONNECTION_ERROR = 'Cohere Transcribe 2 could not be downloaded. Check your connection and try again.'
const GENERIC_ERROR = 'Cohere Transcribe 2 could not be downloaded. Try again.'
const VERIFY_ERROR = 'The downloaded Cohere Transcribe 2 model did not pass SHA-256 verification.'

/** Sanitized error message safe for UI display (never leaks local filesystem paths). */
/** For a computer that can run the model, only not at this moment: what the person can do about it. */
const shortNow = ({ freeDiskBytes }: CohereDeviceHardwareSpecs): string =>
  typeof freeDiskBytes === 'number' && freeDiskBytes < COHERE_MIN_DISK_BYTES
    ? 'Not enough free disk space for Cohere Transcribe 2. It needs at least 1.2 GB.'
    : 'Not enough free memory for Cohere Transcribe 2 right now. Close other apps, then try again.'

export function cohereDeviceUserError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.startsWith('Not enough free disk space') || text.startsWith('This device does not meet')) return text
  const http = text.match(/\bHTTP (\d{3})\b/)
  if (http) return `Cohere Transcribe 2 could not be downloaded (HTTP ${http[1]}). Try again.`
  if (/stalled|timeout/i.test(text)) return CONNECTION_ERROR
  if (/sha256|did not verify|expected /i.test(text)) return VERIFY_ERROR
  const leaked = /\/Users|\\Users|Application Support|[A-Za-z]:\\/.test(text)
  if (leaked && /\b(ENOENT|EACCES|EPERM|ENOSPC|EIO)\b/.test(text)) return SAVE_ERROR
  if (isNetworkFailure(text) || /network|offline/i.test(text)) {
    return CONNECTION_ERROR
  }
  if (leaked || /[\\/]/.test(text)) return GENERIC_ERROR
  return text.length > 0 && text.length <= 240 ? text : GENERIC_ERROR
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (attempt === 3 || !code || !RETRYABLE_RENAME_CODES.has(code)) throw err
      await sleep(50 * (attempt + 1))
    }
  }
  throw lastErr
}

async function atomicReplace(partPath: string, destPath: string): Promise<void> {
  try {
    await renameWithRetry(partPath, destPath)
  } catch (renameErr) {
    if (!(await pathExists(destPath))) throw renameErr
    const bakPath = `${destPath}.bak`
    await rm(bakPath, { force: true }).catch(() => undefined)
    await renameWithRetry(destPath, bakPath)
    try {
      await renameWithRetry(partPath, destPath)
    } catch (swapErr) {
      await renameWithRetry(bakPath, destPath).catch(() => undefined)
      throw swapErr
    }
    await rm(bakPath, { force: true }).catch(() => undefined)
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
  if (signal.aborted) {
    void reader.cancel().catch(() => undefined)
    return Promise.reject(abortedError(signal))
  }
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

async function downloadAndVerifyFile(
  url: string,
  file: CohereTierFile,
  destPath: string,
  fetchImpl: CohereProvisionerDeps['fetchImpl'],
  signal: AbortSignal,
  onBytes: (delta: number) => void
): Promise<void> {
  const partPath = `${destPath}.part`
  const resume = await openResumablePart(partPath, file.bytes)
  const controller = new AbortController()
  const onParentAbort = (): void => {
    if (!controller.signal.aborted) controller.abort(signal.reason ?? new Error('cancelled'))
  }
  if (signal.aborted) throw abortedError(signal)
  signal.addEventListener('abort', onParentAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const armTimeout = (ms: number, reason: string): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(new Error(reason)), ms)
  }
  armTimeout(REQUEST_TIMEOUT_MS, 'Download request timed out')

  let out: ReturnType<typeof createWriteStream> | null = null
  let closed: Promise<void> | null = null
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: resume.headers })
    if (controller.signal.aborted) throw abortedError(controller.signal)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) throw new Error('Empty response body')

    const appending = await continuesPart(res, resume)
    const hash = appending ? resume.hash : createHash('sha256')
    out = createWriteStream(partPath, { flags: appending ? 'a' : 'w', mode: 0o600 })
    let streamErr: Error | null = null
    closed = new Promise<void>((resolve) => {
      out!.once('close', () => resolve())
    })
    out.on('error', (err) => {
      streamErr = err instanceof Error ? err : new Error(String(err))
      if (!controller.signal.aborted) controller.abort(streamErr)
    })

    const reader = res.body.getReader()
    let written = appending ? resume.have : 0
    if (written) onBytes(written)
    let streamDone = false
    try {
      while (true) {
        if (streamErr) throw streamErr
        if (controller.signal.aborted) throw abortedError(controller.signal)
        armTimeout(IDLE_TIMEOUT_MS, 'Download stalled')
        const { done, value } = await readChunk(reader, controller.signal)
        if (done) {
          streamDone = true
          break
        }
        if (!value || value.byteLength === 0) continue
        written += value.byteLength
        if (written > file.bytes) {
          throw new Error(`Downloaded size exceeded expected ${file.bytes} bytes`)
        }
        hash.update(value)
        if (!out.write(value)) {
          const stream = out
          await new Promise<void>((resolve, reject) => {
            if (streamErr) return reject(streamErr)
            if (controller.signal.aborted) return reject(abortedError(controller.signal))
            const cleanup = (): void => {
              stream.off('drain', onDrain)
              stream.off('error', onErr)
              stream.off('close', onClose)
              controller.signal.removeEventListener('abort', onAbort)
            }
            const onDrain = (): void => {
              cleanup()
              resolve()
            }
            const onErr = (err: Error): void => {
              cleanup()
              reject(err)
            }
            const onClose = (): void => {
              cleanup()
              reject(streamErr ?? new Error('Output stream closed while draining'))
            }
            const onAbort = (): void => {
              cleanup()
              reject(abortedError(controller.signal))
            }
            stream.once('drain', onDrain)
            stream.once('error', onErr)
            stream.once('close', onClose)
            controller.signal.addEventListener('abort', onAbort, { once: true })
          })
        }
        onBytes(value.byteLength)
      }
      if (streamErr) throw streamErr
      if (controller.signal.aborted) throw abortedError(controller.signal)
      const stream = out
      await new Promise<void>((resolve, reject) => {
        if (streamErr) {
          reject(streamErr)
          return
        }
        const cleanup = (): void => {
          stream.off('finish', onFinish)
          stream.off('error', onErr)
          stream.off('close', onClose)
        }
        const onFinish = (): void => {
          cleanup()
          resolve()
        }
        const onErr = (err: Error): void => {
          cleanup()
          reject(err)
        }
        const onClose = (): void => {
          cleanup()
          if (streamErr) reject(streamErr)
          else if (stream.writableFinished) resolve()
          else reject(new Error('Output stream closed before finishing'))
        }
        stream.once('finish', onFinish)
        stream.once('error', onErr)
        stream.once('close', onClose)
        stream.end()
      })
      await closed
      out = null
      closed = null
    } catch (loopErr) {
      if (!streamDone) {
        void reader.cancel().catch(() => undefined)
      }
      throw loopErr
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* ignore if reader lock cannot be released during cancellation */
      }
    }

    if (written !== file.bytes) {
      throw new Error(`Expected ${file.bytes} bytes, got ${written}`)
    }
    const digest = hash.digest('hex')
    if (digest !== file.sha256) {
      await rm(partPath, { force: true })
      throw new Error(`SHA-256 mismatch for ${file.filename}`)
    }
    await atomicReplace(partPath, destPath)
  } catch (err) {
    if (out) {
      if (!out.destroyed) out.destroy()
      if (!out.closed && closed) await closed
      out = null
      closed = null
    }
    // What arrived stays for the next try; bytes that cannot be right are dropped when it opens.
    throw err
  } finally {
    signal.removeEventListener('abort', onParentAbort)
    if (timer) clearTimeout(timer)
  }
}

async function defaultReadSpecs(rootDir: string, refreshMemory: boolean): Promise<CohereDeviceHardwareSpecs> {
  if (refreshMemory && process.platform === 'darwin') {
    try {
      await refreshVmStatReading()
    } catch {
      /* fall back to cached reading */
    }
  }
  const availBytes = Math.round(availableMemoryGB() * GIB)
  return {
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: availBytes,
    cpuCores: Math.max(1, cpus().length),
    arch: process.arch,
    platform: process.platform,
    freeDiskBytes: readFreeDiskBytes(rootDir)
  }
}

function defaultDeps(): CohereProvisionerDeps {
  const rootDir = (): string => join(app.getPath('userData'), 'cohere-sherpa')
  return {
    rootDir,
    tiers: COHERE_DEVICE_TIERS,
    readSpecs: (refreshMemory) => defaultReadSpecs(rootDir(), refreshMemory),
    runtimeAvailable: () => packagedParakeetRuntimeAvailable(),
    isCloudOnly: () => isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings?.().enterpriseLive ?? {})),
    downloadsBlocked: speechDownloadsBlockedNow,
    egressAllowed: (host) => hostAllowed(host, storeMod.getEgressAllowlist?.() ?? null),
    selectedEngine: () => storeMod.getSettings?.().asrEngine ?? 'parakeet',
    fetchImpl: proxyFetch((url, init) => appFetch(url, init)),
    releaseHost: () => parakeetRelease(),
    log: {
      info: (...args) => loggerMod.mainLog.info(...args),
      warn: (...args) => loggerMod.mainLog.warn(...args)
    }
  }
}

export interface CohereDeviceProvisioner {
  getState(): Promise<CohereDeviceState>
  canEverRun(): Promise<boolean>
  install(options?: { explicit?: boolean }): Promise<InstalledCohereTier | null>
  stop(): Promise<void>
  remove(): Promise<void>
  bestInstalledTier(): Promise<InstalledCohereTier | null>
  triggerAutoProvisionIfSelected(): void
}

export function createCohereDeviceProvisioner(overrides: Partial<CohereProvisionerDeps> = {}): CohereDeviceProvisioner {
  const deps: CohereProvisionerDeps = { ...defaultDeps(), ...overrides }
  const tiers = deps.tiers ?? COHERE_DEVICE_TIERS

  const verifiedCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()
  const verifyingInFlight = new Map<string, Promise<boolean>>()
  let status: CohereDeviceModelStatus = 'idle'
  let bytesDone = 0
  let bytesTotal = 0
  let activeDownloadTierId: CohereDeviceTierId | null = null
  let lastError: string | undefined
  let inflight: Promise<InstalledCohereTier | null> | null = null
  let stopDownload: AbortController | null = null
  let removeDepth = 0
  let memoryRefreshedOnce = false

  const tierDir = (tierId: CohereDeviceTierId): string => join(deps.rootDir(), tierId)
  const markerPath = (): string => join(deps.rootDir(), USER_REMOVED_MARKER)
  const isUserRemoved = (): Promise<boolean> => pathExists(markerPath())

  const setUserRemoved = async (removed: boolean): Promise<void> => {
    try {
      const path = markerPath()
      if (removed) {
        await mkdir(deps.rootDir(), { recursive: true })
        await writeFile(path, `${Date.now()}\n`, { encoding: 'utf8', mode: 0o600 })
      } else {
        await rm(path, { force: true })
      }
    } catch {
      /* best-effort marker */
    }
  }

  const filesForTier = (spec: CohereDeviceTierSpec): CohereSherpaFiles => {
    const dir = tierDir(spec.id)
    return {
      encoder: join(dir, spec.encoderFile),
      decoder: join(dir, spec.decoderFile),
      tokens: join(dir, spec.tokensFile)
    }
  }

  const verifyFile = async (filePath: string, spec: CohereTierFile): Promise<boolean> => {
    let st: Awaited<ReturnType<typeof stat>>
    try {
      st = await stat(filePath)
    } catch {
      verifiedCache.delete(filePath)
      return false
    }
    if (st.size !== spec.bytes) {
      verifiedCache.delete(filePath)
      return false
    }
    const cached = verifiedCache.get(filePath)
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.sha256 === spec.sha256) {
      return true
    }
    const flightKey = `${filePath}:${st.size}:${st.mtimeMs}:${spec.sha256}`
    const pending = verifyingInFlight.get(flightKey)
    if (pending) return pending
    const task = (async (): Promise<boolean> => {
      try {
        const digest = await sha256OfFile(filePath)
        if (digest !== spec.sha256) {
          verifiedCache.delete(filePath)
          return false
        }
        verifiedCache.set(filePath, { size: st.size, mtimeMs: st.mtimeMs, sha256: digest })
        return true
      } catch {
        verifiedCache.delete(filePath)
        return false
      }
    })().finally(() => {
      if (verifyingInFlight.get(flightKey) === task) verifyingInFlight.delete(flightKey)
    })
    verifyingInFlight.set(flightKey, task)
    return task
  }

  const isTierVerified = async (tierId: CohereDeviceTierId): Promise<boolean> => {
    const spec = tiers[tierId]
    const dir = tierDir(tierId)
    for (const file of spec.files) {
      if (!(await verifyFile(join(dir, file.filename), file))) return false
    }
    return true
  }

  const listInstalledTiers = async (): Promise<CohereDeviceTierId[]> => {
    const found: CohereDeviceTierId[] = []
    for (const tierId of COHERE_TIER_PRIORITY) {
      if (await isTierVerified(tierId)) found.push(tierId)
    }
    return found
  }

  const bestInstalledTier = async (): Promise<InstalledCohereTier | null> => {
    if (deps.isCloudOnly()) return null
    if (!(await deps.runtimeAvailable())) return null
    const installed = await listInstalledTiers()
    if (installed.length === 0) return null
    const specs = await deps.readSpecs(!memoryRefreshedOnce)
    memoryRefreshedOnce = true
    const decision = evaluateCohereHardware(specs)
    if (!decision.eligibleForRuntime) return null
    const spec = tiers[installed[0]]
    return { tier: spec, files: filesForTier(spec) }
  }

  /** What already arrived needs no more room, or a full disk would rule out the model that is nearly here. */
  const readSpecs = async (refreshMemory: boolean): Promise<CohereDeviceHardwareSpecs> => {
    const specs = await deps.readSpecs(refreshMemory)
    const free = specs.freeDiskBytes
    if (free === null || free === undefined) return specs
    const id = COHERE_TIER_PRIORITY[0]
    const kept = await bytesOnDisk(tierDir(id), tiers[id].files)
    // Nor is a resume whose remainder fits held to the floor for starting a download.
    const fits = kept > 0 && free + kept >= tiers[id].totalBytes + DISK_HEADROOM_BYTES
    return { ...specs, freeDiskBytes: fits ? Math.max(free + kept, COHERE_MIN_DISK_BYTES) : free + kept }
  }

  /** Cores, total memory and runtime only: free memory, room and kept bytes change between two presses. */
  const canEverRun = async (): Promise<boolean> => {
    if (deps.isCloudOnly() || !(await deps.runtimeAvailable())) return false
    const specs = await deps.readSpecs(false)
    return evaluateCohereHardware({ ...specs, availableMemoryBytes: specs.totalMemoryBytes, freeDiskBytes: null })
      .eligible
  }

  const getState = async (): Promise<CohereDeviceState> => {
    const specs = await readSpecs(!memoryRefreshedOnce)
    memoryRefreshedOnce = true
    const decision = evaluateCohereHardware(specs)
    const runtimeOk = !deps.isCloudOnly() && (await deps.runtimeAvailable())
    const [installed, userRemoved] = await Promise.all([
      runtimeOk ? listInstalledTiers() : Promise.resolve([] as CohereDeviceTierId[]),
      isUserRemoved()
    ])
    const installedTierId = installed[0] ?? null
    const activeTierId = runtimeOk && decision.eligibleForRuntime && installedTierId ? installedTierId : null
    const available = runtimeOk && (decision.eligible || activeTierId !== null)

    const effectiveSpec = activeDownloadTierId ? tiers[activeDownloadTierId] : tiers[decision.tierId]
    const total = bytesTotal > 0 && inflight ? bytesTotal : effectiveSpec.totalBytes
    const done = installedTierId && !inflight ? tiers[installedTierId].totalBytes : bytesDone
    const progress = installedTierId && !inflight ? 1 : total > 0 ? Math.max(0, Math.min(1, done / total)) : 0

    // A transfer under way stays 'downloading' when free memory drops meanwhile: nothing may start a second one.
    const effectiveStatus: CohereDeviceModelStatus = activeDownloadTierId
      ? 'downloading'
      : !available
        ? 'unavailable'
        : inflight
          ? 'downloading'
          : activeTierId !== null
            ? 'ready'
            : status === 'error'
              ? 'error'
              : 'idle'

    return {
      status: effectiveStatus,
      eligible: decision.eligible,
      recommended: decision.recommended && runtimeOk,
      ready: activeTierId !== null,
      available,
      recommendedTierId: decision.tierId,
      installedTierId,
      activeTierId,
      label: effectiveSpec.label,
      bytesTotal: total,
      bytesDone: done,
      progress,
      ramGB: decision.ramGB,
      cpuCores: decision.cpuCores,
      threads: decision.threads,
      userRemoved,
      reason: decision.reason,
      ...(effectiveStatus === 'error' && lastError ? { error: lastError } : {})
    }
  }

  const install = async (options?: { explicit?: boolean }): Promise<InstalledCohereTier | null> => {
    if (inflight) return inflight
    const explicit = options?.explicit === true
    const abort = new AbortController()
    stopDownload = abort

    const run = Promise.resolve().then(async (): Promise<InstalledCohereTier | null> => {
      try {
        if (abort.signal.aborted || removeDepth > 0) return null
        if (deps.isCloudOnly()) {
          throw new Error('On-device Cohere Transcribe 2 downloads are disabled in Cloud-only mode.')
        }
        if (!(await deps.runtimeAvailable())) {
          throw new Error('On-device sherpa-onnx speech runtime is not available on this build.')
        }
        if (abort.signal.aborted || removeDepth > 0) return null
        if (!explicit && (await isUserRemoved())) return null
        if (abort.signal.aborted || removeDepth > 0) return null

        const specs = await readSpecs(true)
        memoryRefreshedOnce = true
        if (abort.signal.aborted || removeDepth > 0) return null
        const decision = evaluateCohereHardware(specs)
        if (!decision.eligible) {
          if (await canEverRun()) throw new Error(shortNow(specs))
          throw new Error(`This device does not meet Cohere Transcribe 2 requirements (${decision.reason}).`)
        }

        const spec = tiers[decision.tierId]
        if (await isTierVerified(spec.id)) {
          if (abort.signal.aborted || removeDepth > 0) return null
          await setUserRemoved(false)
          status = 'ready'
          bytesTotal = spec.totalBytes
          bytesDone = spec.totalBytes
          lastError = undefined
          return { tier: spec, files: filesForTier(spec) }
        }
        if (abort.signal.aborted || removeDepth > 0) return null

        const blocked = await deps.downloadsBlocked?.()
        if (blocked) throw new Error(typeof blocked === 'string' ? blocked : SPEECH_DOWNLOADS_BLOCKED)
        if (abort.signal.aborted || removeDepth > 0) return null
        if (!deps.egressAllowed(HUGGINGFACE_HOST)) {
          throw new Error('Model downloads from huggingface.co are blocked by network policy.')
        }
        const freeDisk = specs.freeDiskBytes
        const needed = spec.totalBytes + DISK_HEADROOM_BYTES
        if (freeDisk !== null && freeDisk !== undefined && freeDisk < needed) {
          const needGb = (needed / GIB).toFixed(1)
          const haveGb = (freeDisk / GIB).toFixed(1)
          throw new Error(`Not enough free disk space for ${spec.label} (need ${needGb} GB, ${haveGb} GB free).`)
        }

        const dir = tierDir(spec.id)
        await mkdir(dir, { recursive: true })
        if (abort.signal.aborted || removeDepth > 0) return null
        await setUserRemoved(false)
        activeDownloadTierId = spec.id
        status = 'downloading'
        bytesTotal = spec.totalBytes
        bytesDone = 0
        lastError = undefined
        deps.log.info('[cohere-tier] download started', {
          tierId: spec.id,
          bytes: spec.totalBytes,
          ramGB: decision.ramGB,
          cpuCores: decision.cpuCores
        })

        for (const file of spec.files) {
          if (abort.signal.aborted || removeDepth > 0) return null
          const dest = join(dir, file.filename)
          if (await verifyFile(dest, file)) {
            bytesDone = Math.min(spec.totalBytes, bytesDone + file.bytes)
            continue
          }
          await downloadAndVerifyFile(
            cohereTierFileUrl(spec, file),
            file,
            dest,
            deps.fetchImpl,
            abort.signal,
            (delta) => {
              bytesDone = Math.min(spec.totalBytes, bytesDone + delta)
            }
          )
          const st = await stat(dest)
          verifiedCache.set(dest, { size: st.size, mtimeMs: st.mtimeMs, sha256: file.sha256 })
        }

        if (abort.signal.aborted || removeDepth > 0) return null
        if (!(await isTierVerified(spec.id))) {
          throw new Error(VERIFY_ERROR)
        }
        status = 'ready'
        bytesDone = spec.totalBytes
        lastError = undefined
        deps.log.info('[cohere-tier] download verified and ready', { tierId: spec.id, bytes: spec.totalBytes })
        return { tier: spec, files: filesForTier(spec) }
      } catch (err) {
        if (abort.signal.aborted && (removeDepth > 0 || (await isUserRemoved()))) {
          status = 'idle'
          bytesDone = 0
          bytesTotal = 0
          lastError = undefined
          return null
        }
        status = 'error'
        lastError = cohereDeviceUserError(err)
        deps.log.warn('[cohere-tier] download failed:', lastError)
        throw new Error(lastError)
      } finally {
        if (stopDownload === abort) stopDownload = null
        activeDownloadTierId = null
        inflight = null
      }
    })

    inflight = run
    return run
  }

  /** Stop on a model card: what arrived stays for the next try, and nothing restarts it by itself. */
  const stop = async (): Promise<void> => {
    await setUserRemoved(true)
    stopDownload?.abort(new Error('cancelled'))
  }

  const remove = async (): Promise<void> => {
    removeDepth += 1
    try {
      await setUserRemoved(true)
      if (stopDownload) {
        stopDownload.abort(new Error('cancelled'))
      }
      if (inflight) {
        await inflight.catch(() => undefined)
      }
      await deps.releaseHost().catch(() => undefined)
      verifiedCache.clear()
      verifyingInFlight.clear()
      for (const tierId of COHERE_TIER_PRIORITY) {
        await rm(tierDir(tierId), { recursive: true, force: true })
      }
      await setUserRemoved(true)
      status = 'idle'
      bytesDone = 0
      bytesTotal = 0
      lastError = undefined
      deps.log.info('[cohere-tier] model removed by user')
    } finally {
      removeDepth -= 1
    }
  }

  const triggerAutoProvisionIfSelected = (): void => {
    if (deps.selectedEngine() !== 'cohere') return
    if (inflight) return
    void install({ explicit: false }).catch((err) => {
      deps.log.warn('[cohere-tier] auto-install skipped:', cohereDeviceUserError(err))
    })
  }

  return { getState, canEverRun, install, stop, remove, bestInstalledTier, triggerAutoProvisionIfSelected }
}

let singleton: CohereDeviceProvisioner | null = null
function getSingleton(): CohereDeviceProvisioner {
  return (singleton ??= createCohereDeviceProvisioner())
}

export const getCohereDeviceState = (): Promise<CohereDeviceState> => getSingleton().getState()
export const canEverRunCohere = (): Promise<boolean> => getSingleton().canEverRun()
export const installCohereModel = (options?: { explicit?: boolean }): Promise<InstalledCohereTier | null> =>
  getSingleton().install(options)
export const stopCohereDownload = (): Promise<void> => getSingleton().stop()
export const removeCohereModel = (): Promise<void> => getSingleton().remove()
export const bestInstalledCohereTier = (): Promise<InstalledCohereTier | null> => getSingleton().bestInstalledTier()
export const maybeAutoInstallCohereForDevice = (options?: {
  resetUserRemoved?: boolean
}): Promise<InstalledCohereTier | null> =>
  getSingleton()
    .install({ explicit: options?.resetUserRemoved === true })
    .catch(() => null)
export const cohereTierIpcDeps = {
  getCohereState: getCohereDeviceState,
  installCohere: () => installCohereModel({ explicit: true }),
  removeCohere: removeCohereModel,
  bestInstalledCohere: bestInstalledCohereTier
}
