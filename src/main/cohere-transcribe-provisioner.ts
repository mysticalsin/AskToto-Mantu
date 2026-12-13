/**
 * Stream downloader, SHA-256 verifier, and lifecycle manager for Cohere Transcribe 2.0 Nano
 * (sherpa-onnx int8, Apache-2.0, 518 MB, 14 languages).
 *
 * Weights live under <userData>/whisper-sherpa/cohere-transcribe-2-nano/ and are verified by
 * exact byte length and SHA-256 digest before atomic rename. Uses async fs/promises throughout
 * so Electron's main loop never blocks, and runs inside Métis's existing sherpa-onnx utility process.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { net } from 'electron'
import {
  COHERE_TRANSCRIBE_2_NANO_SPEC,
  COHERE_TRANSCRIBE_MODEL_ID,
  cohereTranscribeFileUrl,
  evaluateCohereHardware,
  type CohereTranscribeDeviceState,
  type CohereTranscribeFile,
  type CohereTranscribeModelStatus,
  type CohereTranscribeSpec
} from '@shared/cohere-transcribe'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import type { DeviceHardwareSpecs } from '@shared/whisper-device-tier'
import { packagedParakeetRuntimeAvailable } from './features/components/speech-pack/package-runtime-state'
import { availableMemoryGB, refreshVmStatReading } from './llm/available-memory'
import * as loggerMod from './logger'
import { hostAllowed } from './net/egress-policy'
import { parakeetRelease, type CohereSherpaFiles } from './parakeet'
import * as storeMod from './store'
import { readFreeDiskBytes, whisperSherpaRoot } from './whisper-device-provisioner'

const DISK_HEADROOM_BYTES = 512 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const GIB = 1024 ** 3
const HUGGINGFACE_HOST = 'huggingface.co'
const USER_REMOVED_MARKER = '.cohere-user-removed'

export interface InstalledCohereModel {
  spec: CohereTranscribeSpec
  files: CohereSherpaFiles
}

export interface CohereTranscribeProvisionerDeps {
  rootDir: () => string
  spec?: CohereTranscribeSpec
  readSpecs: (refreshMemory: boolean) => Promise<DeviceHardwareSpecs>
  runtimeAvailable: () => Promise<boolean>
  isCloudOnly: () => boolean
  egressAllowed: (host: string) => boolean
  isSelected: () => boolean
  fetchImpl: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>
  releaseHost: () => Promise<void>
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

const SAVE_ERROR = 'Could not save Cohere Transcribe 2 Nano on this device.'
const CONNECTION_ERROR = 'Cohere Transcribe 2 Nano could not be downloaded. Check your connection and try again.'
const GENERIC_ERROR = 'Cohere Transcribe 2 Nano could not be downloaded. Try again.'
const VERIFY_ERROR = 'The downloaded Cohere Transcribe 2 Nano model did not pass SHA-256 verification.'

export function cohereTranscribeUserError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.startsWith('Not enough free disk space') || text.startsWith('This device does not meet')) return text
  const http = text.match(/\bHTTP (\d{3})\b/)
  if (http) return `Cohere Transcribe 2 Nano could not be downloaded (HTTP ${http[1]}). Try again.`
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

function sha256Of(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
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

export function createCohereTranscribeProvisioner(deps: CohereTranscribeProvisionerDeps) {
  const spec = deps.spec ?? COHERE_TRANSCRIBE_2_NANO_SPEC
  const verifiedCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()
  let status: CohereTranscribeModelStatus = 'idle'
  let progress = 0
  let bytesDone = 0
  let lastError: string | undefined
  let inFlight: Promise<InstalledCohereModel | null> | null = null
  let stopDownload: AbortController | null = null
  let transferSeq = 0

  const modelDir = (): string => join(deps.rootDir(), spec.id)
  const markerPath = (): string => join(deps.rootDir(), USER_REMOVED_MARKER)

  const isUserRemoved = async (): Promise<boolean> => pathExists(markerPath())

  const setUserRemoved = async (removed: boolean): Promise<void> => {
    try {
      if (removed) {
        await mkdir(deps.rootDir(), { recursive: true })
        await writeFile(markerPath(), '1\n', 'utf8')
      } else {
        await rm(markerPath(), { force: true })
      }
    } catch {
      /* best effort marker */
    }
  }

  const filesForSpec = (): CohereSherpaFiles => {
    const dir = modelDir()
    return {
      encoder: join(dir, spec.encoderFile),
      decoder: join(dir, spec.decoderFile),
      tokens: join(dir, spec.tokensFile)
    }
  }

  const verifyFile = async (filePath: string, file: CohereTranscribeFile): Promise<boolean> => {
    let st: Awaited<ReturnType<typeof stat>>
    try {
      st = await stat(filePath)
    } catch {
      verifiedCache.delete(filePath)
      return false
    }
    if (st.size !== file.bytes) {
      verifiedCache.delete(filePath)
      return false
    }
    const cached = verifiedCache.get(filePath)
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.sha256 === file.sha256) {
      return true
    }
    try {
      const digest = await sha256Of(filePath)
      if (digest !== file.sha256) {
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

  const getInstalledCohere = async (): Promise<InstalledCohereModel | null> => {
    const dir = modelDir()
    for (const file of spec.files) {
      if (!(await verifyFile(join(dir, file.filename), file))) return null
    }
    return { spec, files: filesForSpec() }
  }

  const assertDiskHeadroom = (bytes: number, freeDiskBytes: number | null): void => {
    if (freeDiskBytes === null) return
    const needed = bytes + DISK_HEADROOM_BYTES
    if (freeDiskBytes >= needed) return
    const gb = (n: number): string => `${(n / 1e9).toFixed(1)} GB`
    throw new Error(
      `Not enough free disk space for ${spec.label}. Needs ${gb(needed)} ` +
        `(${gb(bytes)} plus ${gb(DISK_HEADROOM_BYTES)} headroom) but only ${gb(freeDiskBytes)} is free.`
    )
  }

  const downloadOne = async (
    file: CohereTranscribeFile,
    dest: string,
    seq: number,
    onChunk: (n: number) => void,
    parent: AbortSignal
  ): Promise<void> => {
    parent.throwIfAborted()
    await mkdir(dirname(dest), { recursive: true })
    const partial = `${dest}.${seq}.partial`
    for (const stale of [partial, `${dest}.partial`]) {
      await rm(stale, { force: true }).catch(() => undefined)
    }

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
      const url = cohereTranscribeFileUrl(spec, file)
      const res = await deps.fetchImpl(url, { signal: ctrl.signal })
      if (ctrl.signal.aborted) throw abortedError(ctrl.signal)
      if (!res.ok) throw new Error(`${file.filename}: HTTP ${res.status}`)
      const header = res.headers.get('content-length')
      const declared = header === null ? Number.NaN : Number(header)
      if (Number.isFinite(declared) && declared !== file.bytes) {
        const error = new Error(`${file.filename}: server declared ${declared} bytes, expected ${file.bytes}`)
        ctrl.abort(error)
        await res.body?.cancel(error).catch(() => undefined)
        throw error
      }
      if (!res.body) throw new Error(`${file.filename}: response carried no body`)

      const reader = res.body.getReader()
      const hash = createHash('sha256')
      let receivedBytes = 0
      const writer = createWriteStream(partial, { autoClose: true, emitClose: true })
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
        throw new Error(`${file.filename}: sha256 did not verify`)
      }
      await atomicReplace(partial, dest)
      const st = await stat(dest)
      verifiedCache.set(dest, { size: st.size, mtimeMs: st.mtimeMs, sha256: digest })
    } catch (error) {
      if (outputClosed) await outputClosed.catch(() => undefined)
      await rm(partial, { force: true }).catch(() => undefined)
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      parent.removeEventListener('abort', stopParent)
    }
  }

  const install = async (): Promise<InstalledCohereModel | null> => {
    if (inFlight) return inFlight

    const run = Promise.resolve().then(async (): Promise<InstalledCohereModel | null> => {
      if (!(await deps.runtimeAvailable())) {
        status = 'unavailable'
        lastError = 'The on-device speech runtime is not configured for this install.'
        return null
      }
      if (deps.isCloudOnly()) {
        status = 'unavailable'
        lastError = 'On-device speech downloads are disabled by organization policy.'
        return null
      }
      const specs = await deps.readSpecs(true)
      const hw = evaluateCohereHardware(specs)
      if (!hw.eligible) {
        status = 'unavailable'
        lastError = `This device does not meet ${spec.label} requirements (${hw.reason}).`
        return null
      }

      const existing = await getInstalledCohere()
      if (existing) {
        await setUserRemoved(false)
        status = 'ready'
        progress = 1
        bytesDone = spec.totalBytes
        lastError = undefined
        return existing
      }

      if (!deps.egressAllowed(HUGGINGFACE_HOST)) {
        status = 'error'
        lastError = 'Model downloads from huggingface.co are blocked by network egress policy.'
        return null
      }
      assertDiskHeadroom(spec.totalBytes, specs.freeDiskBytes ?? null)

      await setUserRemoved(false)
      const seq = ++transferSeq
      const controller = new AbortController()
      stopDownload = controller
      status = 'downloading'
      lastError = undefined
      bytesDone = 0
      progress = 0

      deps.log.info(`[cohere-transcribe] downloading ${spec.id} (${spec.totalBytes} bytes)`)

      const dir = modelDir()
      let completedBytes = 0
      try {
        for (const file of spec.files) {
          const dest = join(dir, file.filename)
          if (await verifyFile(dest, file)) {
            completedBytes += file.bytes
            bytesDone = completedBytes
            progress = Math.min(1, bytesDone / Math.max(1, spec.totalBytes))
            continue
          }
          await downloadOne(
            file,
            dest,
            seq,
            (chunkBytes) => {
              completedBytes += chunkBytes
              bytesDone = Math.min(spec.totalBytes, completedBytes)
              progress = Math.min(1, bytesDone / Math.max(1, spec.totalBytes))
            },
            controller.signal
          )
        }
        const verified = await getInstalledCohere()
        if (!verified) throw new Error(VERIFY_ERROR)
        status = 'ready'
        progress = 1
        bytesDone = spec.totalBytes
        lastError = undefined
        deps.log.info(`[cohere-transcribe] verified and ready (${spec.totalBytes} bytes)`)
        return verified
      } catch (error) {
        if (controller.signal.aborted && (await isUserRemoved())) {
          status = 'idle'
          progress = 0
          bytesDone = 0
          lastError = undefined
          return null
        }
        const message = cohereTranscribeUserError(error)
        status = 'error'
        lastError = message
        deps.log.warn('[cohere-transcribe] download failed:', message)
        throw new Error(message)
      } finally {
        if (stopDownload === controller) stopDownload = null
      }
    })

    const task = run.finally(() => {
      if (inFlight === task) inFlight = null
    })
    inFlight = task
    return task
  }

  const remove = async (): Promise<void> => {
    await setUserRemoved(true)
    stopDownload?.abort(new Error('removed'))
    stopDownload = null
    const pending = inFlight
    if (pending) await pending.catch(() => undefined)
    await deps.releaseHost().catch(() => undefined)
    await rm(modelDir(), { recursive: true, force: true })
    verifiedCache.clear()
    status = 'idle'
    progress = 0
    bytesDone = 0
    lastError = undefined
    deps.log.info('[cohere-transcribe] model removed by user')
  }

  const getState = async (): Promise<CohereTranscribeDeviceState> => {
    const runtimeOk = await deps.runtimeAvailable()
    const cloudOnly = deps.isCloudOnly()
    const specs = await deps.readSpecs(false)
    const hw = evaluateCohereHardware(specs)
    const available = runtimeOk && !cloudOnly && hw.eligible
    const installed = available ? await getInstalledCohere() : null
    const selected = deps.isSelected()
    const removed = await isUserRemoved()

    if (!available) {
      return {
        status: 'unavailable',
        ready: false,
        available: false,
        selected,
        label: spec.label,
        bytesTotal: spec.totalBytes,
        bytesDone: 0,
        progress: 0,
        ramGB: hw.ramGB,
        cpuCores: hw.cpuCores,
        userRemoved: removed,
        ...(lastError ? { error: lastError } : {})
      }
    }

    if (inFlight && status === 'downloading') {
      return {
        status: 'downloading',
        ready: installed !== null,
        available: true,
        selected,
        label: spec.label,
        bytesTotal: spec.totalBytes,
        bytesDone,
        progress,
        ramGB: hw.ramGB,
        cpuCores: hw.cpuCores,
        userRemoved: false
      }
    }

    if (installed) {
      return {
        status: 'ready',
        ready: true,
        available: true,
        selected,
        label: spec.label,
        bytesTotal: spec.totalBytes,
        bytesDone: spec.totalBytes,
        progress: 1,
        ramGB: hw.ramGB,
        cpuCores: hw.cpuCores,
        userRemoved: false
      }
    }

    const effectiveStatus: CohereTranscribeModelStatus = status === 'error' ? 'error' : 'idle'
    return {
      status: effectiveStatus,
      ready: false,
      available: true,
      selected,
      label: spec.label,
      bytesTotal: spec.totalBytes,
      bytesDone: 0,
      progress: 0,
      ramGB: hw.ramGB,
      cpuCores: hw.cpuCores,
      userRemoved: removed,
      ...(effectiveStatus === 'error' && lastError ? { error: lastError } : {})
    }
  }

  return { getState, install, remove, getInstalledCohere }
}

async function readDefaultSpecs(refreshMemory: boolean): Promise<DeviceHardwareSpecs> {
  if (refreshMemory && process.platform === 'darwin') {
    await refreshVmStatReading().catch(() => undefined)
  }
  const availBytes = Math.round(availableMemoryGB(process.platform) * GIB)
  return {
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: availBytes,
    cpuCores: Math.max(1, cpus().length),
    arch: process.arch,
    platform: process.platform,
    freeDiskBytes: readFreeDiskBytes(whisperSherpaRoot())
  }
}

let singleton: ReturnType<typeof createCohereTranscribeProvisioner> | null = null
function getSingleton(): ReturnType<typeof createCohereTranscribeProvisioner> {
  return (singleton ??= createCohereTranscribeProvisioner({
    rootDir: whisperSherpaRoot,
    readSpecs: readDefaultSpecs,
    runtimeAvailable: packagedParakeetRuntimeAvailable,
    isCloudOnly: () => isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings?.().enterpriseLive ?? {})),
    egressAllowed: (host) => hostAllowed(host, storeMod.getEgressAllowlist?.() ?? null),
    isSelected: () => storeMod.getSettings?.().asrLocalModel === COHERE_TRANSCRIBE_MODEL_ID,
    fetchImpl: (url, init) => net.fetch(url, init),
    releaseHost: parakeetRelease,
    log: loggerMod.mainLog
  }))
}

export const getCohereDeviceState = (): Promise<CohereTranscribeDeviceState> => getSingleton().getState()
export const installCohereTranscribeModel = (): Promise<InstalledCohereModel | null> => getSingleton().install()
export const removeCohereTranscribeModel = (): Promise<void> => getSingleton().remove()
export const getInstalledCohereModel = (): Promise<InstalledCohereModel | null> => getSingleton().getInstalledCohere()
