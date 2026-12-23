/**
 * Speaker embedding model resolution and on-demand provisioning (CAM++ 3D-Speaker ONNX, 28.2 MB).
 *
 * Checks packaged/repo `resources/models/speaker/embedding.onnx` first, then falls back to
 * `<userData>/models/speaker/embedding.onnx`. Downloads via Electron `net.fetch` into a `.partial`
 * file, verifies exact byte length and SHA-256 against the pinned manifest entry, and atomically
 * renames into place.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync, statfsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { app, net } from 'electron'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { mainLog } from './logger'
import * as storeMod from './store'
import { renameWhenFreeSync } from './infra/storage/durable-write'

export const SPEAKER_MODEL_URL =
  'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
export const SPEAKER_MODEL_BYTES = 29596979
export const SPEAKER_MODEL_SHA256 = '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5'
export const SPEAKER_MODEL_DISK_HEADROOM_BYTES = 128 * 1024 * 1024

const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const MAX_REDIRECTS = 8

export type EnsureSpeakerModelResult =
  | { ok: true; path: string; source: 'bundled' | 'cached' | 'downloaded' }
  | { ok: false; reason: 'cloud-only' | 'disk-space' | 'network' | 'verify' | 'io'; error: string }

export interface EnsureSpeakerModelDeps {
  bundledPath?: string
  destPath?: string
  url?: string
  expectedBytes?: number
  expectedSha256?: string
  headroomBytes?: number
  isCloudOnly?: () => boolean
  fetchImpl?: typeof net.fetch
  statfsImpl?: (path: string) => { bavail: number; bsize: number }
}

let inFlight: Promise<EnsureSpeakerModelResult> | null = null

function findRepoRoot(startDir: string): string {
  let dir = startDir
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return startDir
}

export function bundledSpeakerModelPath(): string {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'models')
    : join(findRepoRoot(__dirname), 'resources', 'models')
  return join(base, 'speaker', 'embedding.onnx')
}

export function userDataSpeakerModelPath(): string {
  return join(app.getPath('userData'), 'models', 'speaker', 'embedding.onnx')
}

/**
 * Resolve the speaker embedding model path: bundled resources first, then per-user `<userData>/models/speaker/embedding.onnx`.
 */
export function resolveSpeakerModelPath(
  bundled: string = bundledSpeakerModelPath(),
  userDataPath: string = userDataSpeakerModelPath()
): string {
  if (existsSync(bundled)) return bundled
  if (existsSync(userDataPath)) return userDataPath
  return bundled
}

function sha256OfFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function fileMatchesPinned(filePath: string, expectedBytes: number, expectedSha256: string): Promise<boolean> {
  try {
    if (statSync(filePath).size !== expectedBytes) return false
  } catch {
    return false
  }
  try {
    return (await sha256OfFile(filePath)) === expectedSha256
  } catch {
    return false
  }
}

function checkDiskHeadroom(
  dir: string,
  requiredBytes: number,
  headroomBytes: number,
  statfsImpl: (path: string) => { bavail: number; bsize: number }
): { ok: true } | { ok: false; error: string } {
  let freeBytes: number
  try {
    const info = statfsImpl(dir)
    freeBytes = Number(info.bavail) * Number(info.bsize)
  } catch {
    // Unmeasurable filesystem does not refuse.
    return { ok: true }
  }
  if (!Number.isFinite(freeBytes)) return { ok: true }
  const needed = requiredBytes + headroomBytes
  if (freeBytes >= needed) return { ok: true }
  const mb = (n: number): string => `${Math.ceil(n / (1024 * 1024))} MB`
  return {
    ok: false,
    error: `Not enough free disk space for speaker model (needs ${mb(needed)}, available ${mb(freeBytes)}).`
  }
}

function readChunkWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>> {
  if (signal.aborted) {
    const reason = signal.reason
    return Promise.reject(reason instanceof Error ? reason : new Error('aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      const reason = signal.reason
      reject(reason instanceof Error ? reason : new Error('aborted'))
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
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}

async function fetchFollowingRedirects(
  url: string,
  signal: AbortSignal,
  fetchImpl: typeof net.fetch
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(current, { signal })
    if (res.status < 300 || res.status >= 400) return res
    const loc = res.headers.get('location')
    if (!loc) return res
    const next = new URL(loc, current)
    if (next.protocol !== 'https:') throw new Error('Refusing non-HTTPS redirect for speaker model download.')
    current = next.toString()
  }
  throw new Error('Too many redirects while downloading speaker model.')
}

async function runEnsure(deps: EnsureSpeakerModelDeps): Promise<EnsureSpeakerModelResult> {
  const bundled = deps.bundledPath ?? bundledSpeakerModelPath()
  const dest = deps.destPath ?? userDataSpeakerModelPath()
  const url = deps.url ?? SPEAKER_MODEL_URL
  const expectedBytes = deps.expectedBytes ?? SPEAKER_MODEL_BYTES
  const expectedSha256 = deps.expectedSha256 ?? SPEAKER_MODEL_SHA256
  const headroomBytes = deps.headroomBytes ?? SPEAKER_MODEL_DISK_HEADROOM_BYTES
  const fetchImpl = deps.fetchImpl ?? ((u, init) => net.fetch(u, init))
  const statfsImpl = deps.statfsImpl ?? ((dir: string) => statfsSync(dir))

  if (existsSync(bundled)) {
    return { ok: true, path: bundled, source: 'bundled' }
  }
  const cloudOnly =
    deps.isCloudOnly ??
    (() => isCloudOnlyProfile(resolveEnterpriseLiveProfile(storeMod.getSettings?.().enterpriseLive ?? {})))
  if (cloudOnly()) {
    return {
      ok: false,
      reason: 'cloud-only',
      error: 'On-device speaker model downloads are disabled under cloud-only policy.'
    }
  }
  if (await fileMatchesPinned(dest, expectedBytes, expectedSha256)) {
    return { ok: true, path: dest, source: 'cached' }
  }

  const destDir = dirname(dest)
  try {
    mkdirSync(destDir, { recursive: true })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    mainLog.warn('[speaker-model] directory creation failed:', msg)
    return { ok: false, reason: 'io', error: msg }
  }

  const disk = checkDiskHeadroom(destDir, expectedBytes, headroomBytes, statfsImpl)
  if (!disk.ok) {
    mainLog.warn('[speaker-model] refused:', disk.error)
    return { ok: false, reason: 'disk-space', error: disk.error }
  }

  const partial = `${dest}.partial`
  rmSync(partial, { force: true })

  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (ms: number, reason: string): void => {
    clearTimeout(timer)
    timer = setTimeout(() => ctrl.abort(new Error(reason)), ms)
  }
  arm(REQUEST_TIMEOUT_MS, 'Speaker model request timed out.')

  let writer: ReturnType<typeof createWriteStream> | undefined
  let writerClosed: Promise<void> | undefined
  try {
    const res = await fetchFollowingRedirects(url, ctrl.signal, fetchImpl)
    if (!res.ok) {
      return { ok: false, reason: 'network', error: `Speaker model download failed (HTTP ${res.status}).` }
    }
    const contentLengthHeader = res.headers.get('content-length')
    const declared = contentLengthHeader === null ? Number.NaN : Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared !== expectedBytes) {
      const error = new Error(`Speaker model declared ${declared} bytes, expected ${expectedBytes}.`)
      ctrl.abort(error)
      await res.body?.cancel(error).catch(() => undefined)
      return { ok: false, reason: 'verify', error: error.message }
    }
    if (!res.body) {
      return { ok: false, reason: 'network', error: 'Speaker model response carried no body.' }
    }

    const reader = res.body.getReader()
    let receivedBytes = 0
    let completed = false
    const stream = createWriteStream(partial, { autoClose: true, emitClose: true })
    writer = stream
    writerClosed = new Promise<void>((resolve) => stream.once('close', resolve))
    arm(IDLE_TIMEOUT_MS, 'Speaker model download stalled.')

    await pipeline(
      (async function* () {
        try {
          for (;;) {
            const { done, value } = await readChunkWithSignal(reader, ctrl.signal)
            if (done) {
              completed = true
              return
            }
            if (!value) continue
            if (receivedBytes + value.byteLength > expectedBytes) {
              const error = new Error(`Speaker model response exceeded pinned ${expectedBytes} bytes.`)
              ctrl.abort(error)
              throw error
            }
            receivedBytes += value.byteLength
            arm(IDLE_TIMEOUT_MS, 'Speaker model download stalled.')
            yield value
          }
        } finally {
          try {
            if (!completed) await reader.cancel().catch(() => undefined)
            reader.releaseLock()
          } catch {
            /* preserve original error */
          }
        }
      })(),
      stream
    )
    await writerClosed

    const actualSize = statSync(partial).size
    if (actualSize !== expectedBytes) {
      rmSync(partial, { force: true })
      return { ok: false, reason: 'verify', error: `Speaker model got ${actualSize} bytes, expected ${expectedBytes}.` }
    }
    const digest = await sha256OfFile(partial)
    if (digest !== expectedSha256) {
      rmSync(partial, { force: true })
      return { ok: false, reason: 'verify', error: 'Speaker model SHA-256 verification failed.' }
    }

    renameWhenFreeSync(partial, dest)
    mainLog.info('[speaker-model] provisioned embedding.onnx to userData')
    return { ok: true, path: dest, source: 'downloaded' }
  } catch (error) {
    ctrl.abort()
    if (writer && writerClosed) {
      writer.destroy()
      await writerClosed
    }
    rmSync(partial, { force: true })
    const msg = error instanceof Error ? error.message : String(error)
    const isVerify = /exceeded pinned|sha-256|expected \d+ bytes/i.test(msg)
    mainLog.warn('[speaker-model] download failed:', msg)
    return { ok: false, reason: isVerify ? 'verify' : 'network', error: msg }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ensure `embedding.onnx` exists in either bundled resources or `<userData>/models/speaker/embedding.onnx`.
 * Deduplicates concurrent default calls. Never throws.
 */
export function ensureSpeakerEmbeddingModel(deps?: EnsureSpeakerModelDeps): Promise<EnsureSpeakerModelResult> {
  if (deps && Object.keys(deps).length > 0) {
    return runEnsure(deps)
  }
  if (inFlight) return inFlight
  const box: { current: Promise<EnsureSpeakerModelResult> | null } = { current: null }
  const task = runEnsure({}).finally(() => {
    if (inFlight === box.current) inFlight = null
  })
  box.current = task
  inFlight = task
  return task
}
