/**
 * Hardware-gated downloader, verifier, and runtime admission manager for Mistral's latest
 * Voice-to-Text model: `Voxtral-Mini-4B-Realtime-2602`
 * (`ggml-org/Voxtral-Mini-4B-Realtime-2602-GGUF`, Apache-2.0, Q4_K_M + Q8_0 audio projector).
 *
 * Design invariants for zero-stutter performance:
 * - Strictly eligible only on >= 16 GB RAM, >= 6 CPU cores, >= 5 GB available RAM, >= 5 GB free disk.
 *   Low-end 4-core / 8 GB laptops stay 100% on Parakeet / Whisper Base + s1-mini with zero Voxtral cost.
 * - Streams download chunks directly to `.part` files on disk while computing SHA-256 inline (no RAM
 *   buffering, zero UI stutter), then verifies exact byte length + exact SHA-256 before atomic rename.
 * - Runs on Métis's existing `llama-server` (`libmtmd` `input_audio`, llama.cpp PR #30629) — zero extra binaries.
 * - Live runtime memory floor (`5 GiB` available RAM) prevents paging if a 16 GB host is under pressure.
 */
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  promises as fsp,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app, net } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import {
  VOXTRAL_REALTIME_4B_SPEC,
  VOXTRAL_RUNTIME_FLOOR_BYTES,
  evaluateVoxtralHardware,
  type VoxtralDeviceState,
  type VoxtralModelFile,
  type VoxtralModelSpec,
  type VoxtralModelStatus
} from '@shared/speech-hardware-tier'
import type { DeviceHardwareSpecs } from '@shared/whisper-device-tier'
import { availableMemoryGB, refreshVmStatReading } from './llm/available-memory'
import { resolveBinaryPath } from './llm/local-runtime'
import { hostAllowed } from './net/egress-policy'
import * as loggerMod from './logger'
import { SPEECH_DOWNLOADS_BLOCKED, speechDownloadsBlockedNow } from './speech-downloads-blocked'
import * as storeMod from './store'
import { readFreeDiskBytes } from './whisper-device-provisioner'

const GIB = 1024 ** 3
const DISK_HEADROOM_BYTES = GIB
const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const HUGGINGFACE_HOST = 'huggingface.co'
const USER_REMOVED_MARKER = '.user-removed'
const MAX_VOXTRAL_WAV_BASE64_BYTES = 25 * 1024 * 1024

export interface InstalledVoxtralFiles {
  spec: VoxtralModelSpec
  ggufPath: string
  mmprojPath: string
}

export interface VoxtralProvisionerDeps {
  rootDir: () => string
  spec?: VoxtralModelSpec
  readSpecs: (refreshMemory: boolean) => Promise<DeviceHardwareSpecs>
  llamaServerAvailable: () => boolean
  isCloudOnly: () => boolean
  /** Why the company allows no download now, as for the other speech models. */
  downloadsBlocked?: () => boolean | string | Promise<boolean | string>
  egressAllowed: (host: string) => boolean
  fetchImpl: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
}

const SAVE_ERROR = 'Could not save the Voxtral voice-to-text model on this device.'
const CONNECTION_ERROR = 'Voxtral Realtime 4B could not be downloaded. Check your connection and try again.'
const GENERIC_ERROR = 'Voxtral Realtime 4B could not be downloaded. Try again.'
const VERIFY_ERROR = 'The downloaded Voxtral voice-to-text model did not pass SHA-256 verification.'

export function voxtralUserError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (text.startsWith('Not enough free disk space') || text.startsWith('This device does not meet')) return text
  const http = text.match(/\bHTTP (\d{3})\b/)
  if (http) return `Voxtral Realtime 4B could not be downloaded (HTTP ${http[1]}). Try again.`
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

async function defaultReadSpecs(rootDir: string, refreshMemory: boolean): Promise<DeviceHardwareSpecs> {
  if (refreshMemory) {
    try {
      await refreshVmStatReading()
    } catch {
      /* fall back to cached memory reading */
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

function defaultLlamaAvailable(): boolean {
  try {
    return resolveBinaryPath().some((c) => existsSync(c.path))
  } catch {
    return false
  }
}

function defaultDeps(): VoxtralProvisionerDeps {
  const rootDir = (): string => join(app.getPath('userData'), 'voxtral-audio')
  return {
    rootDir,
    spec: VOXTRAL_REALTIME_4B_SPEC,
    readSpecs: (refreshMemory) => defaultReadSpecs(rootDir(), refreshMemory),
    llamaServerAvailable: defaultLlamaAvailable,
    isCloudOnly: () => isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings?.().enterpriseLive ?? {})),
    downloadsBlocked: speechDownloadsBlockedNow,
    egressAllowed: (host) => hostAllowed(host, storeMod.getEgressAllowlist?.() ?? null),
    fetchImpl: (url, init) => net.fetch(url, init),
    log: {
      info: (...args) => loggerMod.mainLog.info(...args),
      warn: (...args) => loggerMod.mainLog.warn(...args)
    }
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
  file: VoxtralModelFile,
  destPath: string,
  fetchImpl: VoxtralProvisionerDeps['fetchImpl'],
  signal: AbortSignal,
  onBytes: (delta: number) => void
): Promise<void> {
  const partPath = `${destPath}.part`
  rmSync(partPath, { force: true })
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
  let verifiedPart = false
  try {
    const res = await fetchImpl(file.url, { signal: controller.signal })
    if (controller.signal.aborted) throw abortedError(controller.signal)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) throw new Error('Empty response body')

    const hash = createHash('sha256')
    out = createWriteStream(partPath, { flags: 'w', mode: 0o600 })
    let streamErr: Error | null = null
    closed = new Promise<void>((resolve) => {
      out!.once('close', () => resolve())
    })
    // Always attach an error listener so ENOSPC / EPERM / EBUSY never become an uncaught main-process crash.
    out.on('error', (err) => {
      streamErr = err instanceof Error ? err : new Error(String(err))
      if (!controller.signal.aborted) controller.abort(streamErr)
    })

    const reader = res.body.getReader()
    let written = 0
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
      await new Promise<void>((resolve, reject) => {
        out!.end((err?: Error | null) => (err ? reject(err) : resolve()))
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
      throw new Error(`SHA-256 mismatch for ${file.filename}`)
    }
    verifiedPart = true

    // Atomic replacement: POSIX renameSync replaces directly; on Windows (where renameSync over an existing
    // target throws EPERM/EEXIST), move old target aside to .bak first and restore it if the new rename fails.
    try {
      renameSync(partPath, destPath)
    } catch (renameErr) {
      if (!existsSync(destPath)) throw renameErr
      const bakPath = `${destPath}.bak`
      try {
        rmSync(bakPath, { force: true })
      } catch {
        /* ignore stale backup removal */
      }
      renameSync(destPath, bakPath)
      try {
        renameSync(partPath, destPath)
      } catch (swapErr) {
        try {
          renameSync(bakPath, destPath)
        } catch {
          /* best-effort restore */
        }
        throw swapErr
      }
      try {
        rmSync(bakPath, { force: true })
      } catch {
        /* best-effort backup cleanup */
      }
    }
  } catch (err) {
    if (out) {
      if (!out.destroyed) out.destroy()
      if (!out.closed && closed) await closed
      out = null
      closed = null
    }
    // Only delete unverified partial files; keep a SHA-256-verified part intact if rename hit a transient lock.
    if (!verifiedPart) {
      try {
        rmSync(partPath, { force: true })
      } catch {
        /* ignore cleanup error on locked temp file */
      }
    }
    throw err
  } finally {
    signal.removeEventListener('abort', onParentAbort)
    if (timer) clearTimeout(timer)
  }
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

export interface VoxtralProvisioner {
  getState(): Promise<VoxtralDeviceState>
  install(): Promise<InstalledVoxtralFiles | null>
  remove(): Promise<void>
  installedFiles(): InstalledVoxtralFiles | null
  canRunNow(): Promise<InstalledVoxtralFiles | null>
}

export function createVoxtralProvisioner(overrides: Partial<VoxtralProvisionerDeps> = {}): VoxtralProvisioner {
  const deps: VoxtralProvisionerDeps = { ...defaultDeps(), ...overrides }
  const spec = deps.spec ?? VOXTRAL_REALTIME_4B_SPEC

  let status: VoxtralModelStatus = 'idle'
  let bytesDone = 0
  let lastError: string | undefined
  let inflight: Promise<InstalledVoxtralFiles | null> | null = null
  let stopDownload: AbortController | null = null
  let removeDepth = 0
  // Per-file SHA-256 verification cache keyed by path -> (mtimeMs, size, verifiedSha256)
  const verifiedHashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>()

  const modelDir = (): string => join(deps.rootDir(), 'voxtral-mini-4b-realtime-2602')
  const markerPath = (): string => join(deps.rootDir(), USER_REMOVED_MARKER)
  const isUserRemoved = (): boolean => existsSync(markerPath())

  const verifyFileIntegrity = async (filePath: string, expected: VoxtralModelFile): Promise<boolean> => {
    try {
      const st = statSync(filePath)
      if (st.size !== expected.bytes) return false
      const cached = verifiedHashCache.get(filePath)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size && cached.sha256 === expected.sha256) {
        return true
      }
      const actual = await sha256File(filePath)
      if (actual !== expected.sha256) {
        verifiedHashCache.delete(filePath)
        return false
      }
      verifiedHashCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, sha256: actual })
      return true
    } catch {
      verifiedHashCache.delete(filePath)
      return false
    }
  }

  const installedFiles = (): InstalledVoxtralFiles | null => {
    const dir = modelDir()
    const ggufPath = join(dir, spec.gguf.filename)
    const mmprojPath = join(dir, spec.mmproj.filename)
    try {
      if (statSync(ggufPath).size !== spec.gguf.bytes) return null
      if (statSync(mmprojPath).size !== spec.mmproj.bytes) return null
      return { spec, ggufPath, mmprojPath }
    } catch {
      return null
    }
  }

  const verifyInstalledFiles = async (): Promise<InstalledVoxtralFiles | null> => {
    const candidate = installedFiles()
    if (!candidate) return null
    const [ggufOk, mmprojOk] = await Promise.all([
      verifyFileIntegrity(candidate.ggufPath, spec.gguf),
      verifyFileIntegrity(candidate.mmprojPath, spec.mmproj)
    ])
    return ggufOk && mmprojOk ? candidate : null
  }

  const getState = async (): Promise<VoxtralDeviceState> => {
    const specs = await deps.readSpecs(false)
    const decision = evaluateVoxtralHardware(specs)
    const installed = installedFiles()
    const runtimeOk = deps.llamaServerAvailable() && !deps.isCloudOnly()
    // Strictly hardware-gated: ineligible low-end hosts never report Voxtral available or ready.
    const available = runtimeOk && decision.eligible
    const effectiveStatus: VoxtralModelStatus = !available
      ? 'unavailable'
      : inflight
        ? 'downloading'
        : installed
          ? 'ready'
          : status === 'error'
            ? 'error'
            : 'idle'

    return {
      status: effectiveStatus,
      eligible: decision.eligible,
      recommended: decision.recommended && runtimeOk,
      ready: installed !== null && available,
      available,
      label: spec.label,
      bytesTotal: spec.totalBytes,
      bytesDone: installed ? spec.totalBytes : bytesDone,
      progress: installed ? 1 : spec.totalBytes > 0 ? Math.min(1, bytesDone / spec.totalBytes) : 0,
      ramGB: decision.ramGB,
      cpuCores: decision.cpuCores,
      userRemoved: isUserRemoved(),
      reason: decision.reason,
      ...(effectiveStatus === 'error' && lastError ? { error: lastError } : {})
    }
  }

  const install = async (): Promise<InstalledVoxtralFiles | null> => {
    if (inflight) return inflight

    const abort = new AbortController()
    stopDownload = abort

    // Defer execution by one microtask so `inflight = run` always binds BEFORE `finally` clears it,
    // preventing a synchronous pre-await throw from latching a dead rejected promise.
    const run = Promise.resolve().then(async (): Promise<InstalledVoxtralFiles | null> => {
      try {
        if (abort.signal.aborted || removeDepth > 0) return null
        if (deps.isCloudOnly()) throw new Error('On-device Voxtral downloads are disabled in Cloud-only mode.')
        if (!deps.llamaServerAvailable()) throw new Error('Local AI runtime is not available on this device.')
        const specs = await deps.readSpecs(true)
        if (abort.signal.aborted || removeDepth > 0) return null
        const decision = evaluateVoxtralHardware(specs)
        if (!decision.eligible) {
          throw new Error(`This device does not meet Voxtral requirements (${decision.reason}).`)
        }

        // Only reuse pre-existing files after hardware/policy gates AND full SHA-256 verification pass.
        const existingVerified = await verifyInstalledFiles()
        if (abort.signal.aborted || removeDepth > 0) return null
        if (existingVerified) {
          status = 'ready'
          bytesDone = spec.totalBytes
          lastError = undefined
          return existingVerified
        }

        const blocked = await deps.downloadsBlocked?.()
        if (abort.signal.aborted || removeDepth > 0) return null
        if (blocked) throw new Error(typeof blocked === 'string' ? blocked : SPEECH_DOWNLOADS_BLOCKED)
        if (!deps.egressAllowed(HUGGINGFACE_HOST)) {
          throw new Error('Model downloads from huggingface.co are blocked by network policy.')
        }
        const freeDisk = specs.freeDiskBytes
        const needed = spec.totalBytes + DISK_HEADROOM_BYTES
        if (freeDisk !== null && freeDisk !== undefined && freeDisk < needed) {
          const needGb = (needed / GIB).toFixed(1)
          const haveGb = (freeDisk / GIB).toFixed(1)
          throw new Error(`Not enough free disk space for Voxtral Realtime 4B (need ${needGb} GB, ${haveGb} GB free).`)
        }

        if (abort.signal.aborted || removeDepth > 0) return null
        mkdirSync(modelDir(), { recursive: true })
        rmSync(markerPath(), { force: true })
        status = 'downloading'
        bytesDone = 0
        lastError = undefined
        deps.log.info('[voxtral] download started', { bytes: spec.totalBytes, ramGB: decision.ramGB })

        for (const file of spec.files) {
          if (abort.signal.aborted || removeDepth > 0) return null
          const dest = join(modelDir(), file.filename)
          if (await verifyFileIntegrity(dest, file)) {
            bytesDone += file.bytes
            continue
          }
          await downloadAndVerifyFile(file, dest, deps.fetchImpl, abort.signal, (delta) => {
            bytesDone = Math.min(spec.totalBytes, bytesDone + delta)
          })
          if (abort.signal.aborted || removeDepth > 0) return null
          // Cache verified hash immediately after atomic rename.
          const st = statSync(dest)
          verifiedHashCache.set(dest, { mtimeMs: st.mtimeMs, size: st.size, sha256: file.sha256 })
        }

        if (abort.signal.aborted || removeDepth > 0) return null
        const ready = await verifyInstalledFiles()
        if (abort.signal.aborted || removeDepth > 0) return null
        if (!ready) throw new Error(VERIFY_ERROR)
        status = 'ready'
        bytesDone = spec.totalBytes
        lastError = undefined
        deps.log.info('[voxtral] download verified and ready', { bytes: spec.totalBytes })
        return ready
      } catch (err) {
        if (abort.signal.aborted && (removeDepth > 0 || isUserRemoved())) {
          status = 'idle'
          bytesDone = 0
          lastError = undefined
          return null
        }
        status = 'error'
        lastError = voxtralUserError(err)
        deps.log.warn('[voxtral] download failed:', lastError)
        throw new Error(lastError)
      } finally {
        if (stopDownload === abort) stopDownload = null
        inflight = null
      }
    })

    inflight = run
    return run
  }

  const remove = async (): Promise<void> => {
    removeDepth += 1
    try {
      await fsp.mkdir(deps.rootDir(), { recursive: true })
      await fsp.writeFile(markerPath(), `${Date.now()}\n`, { encoding: 'utf8', mode: 0o600 })
      if (stopDownload) {
        stopDownload.abort(new Error('cancelled'))
      }
      if (inflight) {
        await inflight.catch(() => undefined)
      }
      verifiedHashCache.clear()
      await fsp.rm(modelDir(), { recursive: true, force: true })
      await fsp.mkdir(deps.rootDir(), { recursive: true })
      await fsp.writeFile(markerPath(), `${Date.now()}\n`, { encoding: 'utf8', mode: 0o600 })
      status = 'idle'
      bytesDone = 0
      lastError = undefined
      deps.log.info('[voxtral] model removed by user')
    } finally {
      removeDepth -= 1
    }
  }

  const canRunNow = async (): Promise<InstalledVoxtralFiles | null> => {
    if (deps.isCloudOnly() || !deps.llamaServerAvailable()) return null
    const specs = await deps.readSpecs(true)
    const decision = evaluateVoxtralHardware(specs)
    if (!decision.eligible || specs.availableMemoryBytes < VOXTRAL_RUNTIME_FLOOR_BYTES) return null
    return verifyInstalledFiles()
  }

  return { getState, install, remove, installedFiles, canRunNow }
}

/**
 * Builds an OpenAI-compatible `/v1/chat/completions` Voice-to-Text payload for Métis's bundled
 * `llama-server` (`libmtmd` `input_audio`, llama.cpp PR #30629) running
 * `Voxtral-Mini-4B-Realtime-2602-Q4_K_M.gguf` + `mmproj-Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf`.
 * Pure speech-to-text ONLY (temperature 0, verbatim transcript, no commentary).
 */
export function buildVoxtralTranscribePayload(
  wavBase64: string,
  language?: string
): {
  model: string
  temperature: number
  messages: Array<{
    role: 'user'
    content: Array<
      { type: 'text'; text: string } | { type: 'input_audio'; input_audio: { data: string; format: 'wav' } }
    >
  }>
} {
  const cleaned = wavBase64.trim()
  if (!cleaned || cleaned.length > MAX_VOXTRAL_WAV_BASE64_BYTES) {
    throw new Error('Voxtral audio chunk is empty or exceeds the 25 MB limit.')
  }
  const langHint =
    typeof language === 'string' && language.trim() && language.trim().toLowerCase() !== 'auto'
      ? ` Language: ${language.trim()}.`
      : ''
  return {
    model: VOXTRAL_REALTIME_4B_SPEC.gguf.filename,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Transcribe this speech verbatim into plain text with no commentary.${langHint}`
          },
          { type: 'input_audio', input_audio: { data: cleaned, format: 'wav' } }
        ]
      }
    ]
  }
}

/**
 * Hardware-aware `llama-server` argv for running Voxtral-Mini-4B-Realtime-2602 voice-to-text
 * without starving the Electron UI or causing audio stutters.
 */
export function buildVoxtralLlamaServerArgs(
  files: InstalledVoxtralFiles,
  port: number,
  cpuCores = Math.max(1, cpus().length)
): string[] {
  // Cap CPU threads to leave headroom for Electron compositor + audio worklets (zero stutter).
  const threads = Math.max(2, Math.min(6, Math.floor(cpuCores * 0.5)))
  return [
    '-m',
    files.ggufPath,
    '--mmproj',
    files.mmprojPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-c',
    String(files.spec.ctxSize),
    '-t',
    String(threads),
    '-ngl',
    '99',
    '--parallel',
    '1',
    '--flash-attn',
    'on'
  ]
}

let singleton: VoxtralProvisioner | null = null
function getSingleton(): VoxtralProvisioner {
  return (singleton ??= createVoxtralProvisioner())
}

export const getVoxtralDeviceState = (): Promise<VoxtralDeviceState> => getSingleton().getState()
export const installVoxtralModel = (): Promise<InstalledVoxtralFiles | null> => getSingleton().install()
export const removeVoxtralModel = (): Promise<void> => getSingleton().remove()
export const canRunVoxtralNow = (): Promise<InstalledVoxtralFiles | null> => getSingleton().canRunNow()
