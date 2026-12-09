/**
 * Hardware-aware downloader, verifier, and runtime admission manager for Cohere Transcribe 2
 * (`sherpa-onnx` INT8, Apache-2.0, 14 languages).
 *
 * Models live under `<userData>/cohere-sherpa/<tier-id>/` and are verified by exact byte size
 * and SHA-256 digest before atomic rename. Uses async fs/promises exclusively so Electron's
 * main thread never blocks on disk I/O.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app, net } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  COHERE_DEVICE_TIERS,
  COHERE_RUNTIME_FLOOR_BYTES,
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
import { packagedParakeetRuntimeAvailable } from './features/components/speech-pack/package-runtime-state'
import { availableMemoryGB, refreshVmStatReading } from './llm/available-memory'
import * as loggerMod from './logger'
import { hostAllowed } from './net/egress-policy'
import { parakeetRelease, type CohereSherpaFiles } from './parakeet'
import * as storeMod from './store'
import { readFreeDiskBytes } from './whisper-device-provisioner'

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
  egressAllowed: (host: string) => boolean
  selectedEngine: () => string
  fetchImpl: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>
  releaseHost: () => Promise<void>
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

const SAVE_ERROR = 'Could not save the Cohere Transcribe 2 model on this device.'
const CONNECTION_ERROR = 'Cohere Transcribe 2 could not be downloaded. Check your connection and try again.'
const GENERIC_ERROR = 'Cohere Transcribe 2 could not be downloaded. Try again.'
const VERIFY_ERROR = 'The downloaded Cohere Transcribe 2 model did not pass SHA-256 verification.'

/** Sanitized error message safe for UI display (never leaks local filesystem paths). */
export function cohereDeviceUserError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.startsWith('Not enough free disk space') || text.startsWith('This device does not meet')) return text
  const http = text.match(/\bHTTP (\d{3})\b/)
  if (http) return `Cohere Transcribe 2 could not be downloaded (HTTP ${http[1]}). Try again.`
  if (/stalled|timeout/i.test(text)) return CONNECTION_ERROR
  if (/sha256|did not verify|expected /i.test(text)) return VERIFY_ERROR
  const leaked = /\/Users|\\Users|Application Support|[A-Za-z]:\\/.test(text)
  if (leaked && /\b(ENOENT|EACCES|EPERM|ENOSPC|EIO)\b/.test(text)) return SAVE_ERROR
  if (/\b(ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\b|network|offline|fetch failed/i.test(text)) {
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

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function atomicReplace(partPath: string, destPath: string): Promise<void> {
  try {
    await rename(partPath, destPath)
  } catch (renameErr) {
    if (!(await pathExists(destPath))) throw renameErr
    const bakPath = `${destPath}.bak`
    await rm(bakPath, { force: true }).catch(() => undefined)
    await rename(destPath, bakPath)
    try {
      await rename(partPath, destPath)
    } catch (swapErr) {
      await rename(bakPath, destPath).catch(() => undefined)
      throw swapErr
    }
    await rm(bakPath, { force: true }).catch(() => undefined)
  }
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
  await rm(partPath, { force: true })
  const controller = new AbortController()
  const onParentAbort = (): void => {
    if (!controller.signal.aborted) controller.abort(signal.reason ?? new Error('cancelled'))
  }
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('cancelled')
  signal.addEventListener('abort', onParentAbort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const armTimeout = (ms: number, reason: string): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(new Error(reason)), ms)
  }
  armTimeout(REQUEST_TIMEOUT_MS, 'Download request timed out')

  let out: ReturnType<typeof createWriteStream> | null = null
  let closed: Promise<void> | null = null
  let verifiedPart = false
  try {
    const res = await fetchImpl(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) throw new Error('Empty response body')

    const hash = createHash('sha256')
    out = createWriteStream(partPath, { flags: 'w', mode: 0o600 })
    let streamErr: Error | null = null
    closed = new Promise<void>((resolve) => {
      out!.once('close', () => resolve())
    })
    out.on('error', (err) => {
      streamErr = err instanceof Error ? err : new Error(String(err))
      if (!controller.signal.aborted) controller.abort(streamErr)
    })

    const reader = res.body.getReader()
    let written = 0
    try {
      while (true) {
        if (streamErr) throw streamErr
        armTimeout(IDLE_TIMEOUT_MS, 'Download stalled')
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        written += value.byteLength
        if (written > file.bytes) {
          throw new Error(`Downloaded size exceeded expected ${file.bytes} bytes`)
        }
        hash.update(value)
        if (!out.write(value)) {
          await new Promise<void>((resolve, reject) => {
            if (streamErr) return reject(streamErr)
            const onDrain = (): void => {
              out!.off('error', onErr)
              resolve()
            }
            const onErr = (err: Error): void => {
              out!.off('drain', onDrain)
              reject(err)
            }
            out!.once('drain', onDrain)
            out!.once('error', onErr)
          })
        }
        onBytes(value.byteLength)
      }
      if (streamErr) throw streamErr
      await new Promise<void>((resolve, reject) => {
        out!.end((err?: Error | null) => (err ? reject(err) : resolve()))
      })
      await closed
      out = null
      closed = null
    } finally {
      reader.releaseLock()
    }

    if (written !== file.bytes) {
      throw new Error(`Expected ${file.bytes} bytes, got ${written}`)
    }
    const digest = hash.digest('hex')
    if (digest !== file.sha256) {
      throw new Error(`SHA-256 mismatch for ${file.filename}`)
    }
    verifiedPart = true
    await atomicReplace(partPath, destPath)
  } catch (err) {
    if (out) {
      if (!out.destroyed) out.destroy()
      if (!out.closed && closed) await closed
      out = null
      closed = null
    }
    if (!verifiedPart) {
      await rm(partPath, { force: true }).catch(() => undefined)
    }
    throw err
  } finally {
    signal.removeEventListener('abort', onParentAbort)
    if (timer) clearTimeout(timer)
  }
}

async function defaultReadSpecs(rootDir: string, refreshMemory: boolean): Promise<CohereDeviceHardwareSpecs> {
  if (refreshMemory) {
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
    egressAllowed: (host) => hostAllowed(host, storeMod.getEgressAllowlist?.() ?? null),
    selectedEngine: () => storeMod.getSettings?.().asrEngine ?? 'parakeet',
    fetchImpl: (url, init) => net.fetch(url, init),
    releaseHost: () => parakeetRelease(),
    log: {
      info: (...args) => loggerMod.mainLog.info(...args),
      warn: (...args) => loggerMod.mainLog.warn(...args)
    }
  }
}

export interface CohereDeviceProvisioner {
  getState(): Promise<CohereDeviceState>
  install(options?: { explicit?: boolean }): Promise<InstalledCohereTier | null>
  remove(): Promise<void>
  bestInstalledTier(): Promise<InstalledCohereTier | null>
  triggerAutoProvisionIfSelected(): void
}

export function createCohereDeviceProvisioner(overrides: Partial<CohereProvisionerDeps> = {}): CohereDeviceProvisioner {
  const deps: CohereProvisionerDeps = { ...defaultDeps(), ...overrides }
  const tiers = deps.tiers ?? COHERE_DEVICE_TIERS

  const verifiedCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()
  let status: CohereDeviceModelStatus = 'idle'
  let bytesDone = 0
  let bytesTotal = 0
  let activeDownloadTierId: CohereDeviceTierId | null = null
  let lastError: string | undefined
  let inflight: Promise<InstalledCohereTier | null> | null = null
  let stopDownload: AbortController | null = null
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
    try {
      const digest = await sha256File(filePath)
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
    if (!decision.eligible || specs.availableMemoryBytes < COHERE_RUNTIME_FLOOR_BYTES) return null
    const spec = tiers[installed[0]]
    return { tier: spec, files: filesForTier(spec) }
  }

  const getState = async (): Promise<CohereDeviceState> => {
    const specs = await deps.readSpecs(!memoryRefreshedOnce)
    memoryRefreshedOnce = true
    const decision = evaluateCohereHardware(specs)
    const runtimeOk = !deps.isCloudOnly() && (await deps.runtimeAvailable())
    const [installed, userRemoved] = await Promise.all([
      runtimeOk ? listInstalledTiers() : Promise.resolve([] as CohereDeviceTierId[]),
      isUserRemoved()
    ])
    const installedTierId = installed[0] ?? null
    const available = runtimeOk && decision.eligible
    const activeTierId =
      available && installedTierId && specs.availableMemoryBytes >= COHERE_RUNTIME_FLOOR_BYTES ? installedTierId : null

    const effectiveSpec = activeDownloadTierId ? tiers[activeDownloadTierId] : tiers[decision.tierId]
    const total = bytesTotal > 0 && inflight ? bytesTotal : effectiveSpec.totalBytes
    const done = installedTierId && !inflight ? tiers[installedTierId].totalBytes : bytesDone
    const progress =
      installedTierId && !inflight ? 1 : total > 0 ? Math.max(0, Math.min(1, done / total)) : 0

    const effectiveStatus: CohereDeviceModelStatus = !available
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

    const run = Promise.resolve().then(async (): Promise<InstalledCohereTier | null> => {
      const abort = new AbortController()
      stopDownload = abort
      try {
        if (deps.isCloudOnly()) {
          throw new Error('On-device Cohere Transcribe 2 downloads are disabled in Cloud-only mode.')
        }
        if (!(await deps.runtimeAvailable())) {
          throw new Error('On-device sherpa-onnx speech runtime is not available on this build.')
        }
        if (!explicit && (await isUserRemoved())) return null

        const specs = await deps.readSpecs(true)
        memoryRefreshedOnce = true
        const decision = evaluateCohereHardware(specs)
        if (!decision.eligible) {
          throw new Error(`This device does not meet Cohere Transcribe 2 requirements (${decision.reason}).`)
        }

        const spec = tiers[decision.tierId]
        if (await isTierVerified(spec.id)) {
          await setUserRemoved(false)
          status = 'ready'
          bytesTotal = spec.totalBytes
          bytesDone = spec.totalBytes
          lastError = undefined
          return { tier: spec, files: filesForTier(spec) }
        }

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

        if (!(await isTierVerified(spec.id))) {
          throw new Error(VERIFY_ERROR)
        }
        status = 'ready'
        bytesDone = spec.totalBytes
        lastError = undefined
        deps.log.info('[cohere-tier] download verified and ready', { tierId: spec.id, bytes: spec.totalBytes })
        return { tier: spec, files: filesForTier(spec) }
      } catch (err) {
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

  const remove = async (): Promise<void> => {
    if (stopDownload) {
      stopDownload.abort(new Error('cancelled'))
    }
    if (inflight) {
      await inflight.catch(() => undefined)
    }
    await deps.releaseHost().catch(() => undefined)
    verifiedCache.clear()
    for (const tierId of COHERE_TIER_PRIORITY) {
      await rm(tierDir(tierId), { recursive: true, force: true })
    }
    await setUserRemoved(true)
    status = 'idle'
    bytesDone = 0
    bytesTotal = 0
    lastError = undefined
    deps.log.info('[cohere-tier] model removed by user')
  }

  const triggerAutoProvisionIfSelected = (): void => {
    if (deps.selectedEngine() !== 'cohere') return
    if (inflight) return
    void install({ explicit: false }).catch((err) => {
      deps.log.warn('[cohere-tier] auto-install skipped:', cohereDeviceUserError(err))
    })
  }

  return { getState, install, remove, bestInstalledTier, triggerAutoProvisionIfSelected }
}

let singleton: CohereDeviceProvisioner | null = null
function getSingleton(): CohereDeviceProvisioner {
  return (singleton ??= createCohereDeviceProvisioner())
}

export const getCohereDeviceState = (): Promise<CohereDeviceState> => getSingleton().getState()
export const installCohereModel = (options?: { explicit?: boolean }): Promise<InstalledCohereTier | null> =>
  getSingleton().install(options)
export const removeCohereModel = (): Promise<void> => getSingleton().remove()
export const bestInstalledCohereTier = (): Promise<InstalledCohereTier | null> => getSingleton().bestInstalledTier()
export const triggerCohereAutoProvisionIfSelected = (): void => getSingleton().triggerAutoProvisionIfSelected()
export const maybeAutoInstallCohereForDevice = (options?: { resetUserRemoved?: boolean }): Promise<InstalledCohereTier | null> =>
  getSingleton().install({ explicit: options?.resetUserRemoved === true }).catch(() => null)
export const cohereTierIpcDeps = {
  getCohereState: getCohereDeviceState,
  installCohere: () => installCohereModel({ explicit: true }),
  removeCohere: removeCohereModel,
  bestInstalledCohere: bestInstalledCohereTier
}
