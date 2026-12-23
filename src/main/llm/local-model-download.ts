import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { net } from 'electron'
import { auditLog } from '../logger'
import {
  assertRamOk,
  assertRoomFor,
  getModel,
  modelPaths,
  modelSource,
  verifyIntegrity,
  type LocalModelDownloadState,
  type LocalModelFile
} from './local-models'
import { renameWhenFree } from '../infra/storage/durable-write'

/**
 * Provisioning for optional Métis Local models. The installed compact model is verified in place and
 * never downloaded or modified. Explicit larger-model selections and unbundled development runs use
 * the writable per-user directory. Provisioning is triggered by Local AI opt-in or an explicit Retry.
 * This is the ONLY place installed application code reaches the network for optional model weights:
 *
 *   - the URL is an immutable upstream revision (commit hash in the path), never a branch;
 *   - Content-Length must equal the pinned byte count BEFORE a single byte is written;
 *   - the finished file must match the pinned SHA-256, or it is deleted rather than kept;
 *   - bytes land in a `.partial` file and are renamed into place only after that check passes, so a
 *     half-written or tampered file can never be mistaken for a usable model by a later run.
 *
 * Transport is Electron's `net.fetch`, NOT `node:https` (MQA-185). node:https consults neither the OS/PAC
 * proxy nor HTTP(S)_PROXY, and `setGlobalDispatcher` in net/install-proxy.ts only rebinds undici's
 * `fetch` — so a node:https request was the single outbound call in the whole main process that could
 * not traverse a corporate proxy. Since this fetch is the ONLY way an installed app can obtain the
 * weights, that made Métis Local permanently unprovisionable on exactly the managed networks
 * install-proxy.ts exists for. net.fetch resolves the proxy per request host, which also covers a PAC
 * that routes huggingface.co differently from the provider host install-proxy.ts probes with.
 *
 * Failure is non-fatal by design. Métis Local is one route among several — a machine that is offline,
 * behind a blocked proxy, or short on disk simply keeps using the cloud/CLI routes, and the next launch
 * retries while opted in. Nothing here is allowed to block or crash app startup. It is no longer SILENT, though: the
 * state below is what Settings reads, so an in-flight or failed fetch reads as itself instead of as a
 * damaged install (MQA-186/187).
 */

const REQUEST_TIMEOUT_MS = 60_000
const IDLE_TIMEOUT_MS = 120_000
const MAX_ATTEMPTS = 3
const MAX_REDIRECTS = 8

const IDLE: LocalModelDownloadState = { modelId: null, status: 'idle', progress: 0 }

let inFlight: Promise<boolean> | null = null
let state: LocalModelDownloadState = IDLE

/**
 * What the fetch is doing right now. Read by the localModels:list IPC handler and folded into the summary
 * Settings already polls, so there is no second channel to keep in sync — and nothing new can cross the
 * main→renderer boundary beyond a status word and a fraction.
 */
export function localModelDownloadState(): LocalModelDownloadState {
  return state
}

/**
 * Whether this machine should fetch the on-device weights at all.
 *
 * Installed compact weights never need a fetch. Downloads must also meet the RAM floor, since bytes
 * below it cannot be used. The separate provisioning policy owns opt-in and organization restrictions.
 */
export function shouldFetchWeights(modelId: string): boolean {
  try {
    assertRamOk(modelId)
    if (modelSource(modelId) === 'bundled') return false
  } catch {
    return false
  }
  return true
}

function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/** True when `path` already exists with the pinned size AND hash. */
async function alreadyValid(path: string, spec: LocalModelFile): Promise<boolean> {
  try {
    if (statSync(path).size !== spec.bytes) return false
  } catch {
    return false
  }
  return (await sha256Of(path)) === spec.sha256
}

/**
 * Hugging Face `resolve/<commit>/` URLs 302 to the Xet/CDN host (us.aws.cdn.hf.co) with a ~1 KB
 * text/plain body. If Electron `net.fetch` hands back that 302 instead of following it — observed as
 * HTTP 302 or `server declared 1032 bytes` — the transfer never starts and Settings looks idle. Follow
 * https Location hops ourselves; a fetch that already landed on 200 is a no-op.
 */
async function fetchFollowingRedirects(
  url: string,
  signal: AbortSignal,
  authorize?: () => Promise<boolean>,
  validateCurrent?: () => boolean
): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (authorize && !(await authorize())) throw new Error('local model authority changed before transfer')
    if (validateCurrent && !validateCurrent()) throw new Error('local model authority changed before transfer')
    const res = await net.fetch(current, { signal })
    if (res.status < 300 || res.status >= 400) return res
    const loc = res.headers.get('location')
    if (!loc) return res
    const next = new URL(loc, current).toString()
    if (!/^https:\/\//i.test(next)) {
      throw new Error(`refusing non-https redirect from ${current}`)
    }
    current = next
  }
  throw new Error(`too many redirects for ${url}`)
}

async function downloadOne(
  file: 'gguf' | 'mmproj',
  spec: LocalModelFile,
  dest: string,
  onChunk: (bytes: number) => void,
  authorize?: () => Promise<boolean>,
  validateCurrent?: () => boolean
): Promise<void> {
  mkdirSync(dirname(dest), { recursive: true })
  // Before the network is touched: a transfer that cannot fit must not start.
  assertRoomFor(spec.bytes, dirname(dest), file)
  const partial = `${dest}.partial`
  rmSync(partial, { force: true })

  // One controller carries both deadlines. net.fetch hands back a Response, not a socket, so the idle
  // guard node:https got from res.setTimeout has to be rebuilt here: a proxy that accepts the connection
  // and then stops sending bytes would otherwise hold the transfer open indefinitely.
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (ms: number, why: string): void => {
    clearTimeout(timer)
    timer = setTimeout(() => ctrl.abort(new Error(why)), ms)
  }
  arm(REQUEST_TIMEOUT_MS, `${file}: request timeout for ${spec.url}`)

  let output: ReturnType<typeof createWriteStream> | undefined
  let outputClosed: Promise<void> | undefined
  try {
    const res = await fetchFollowingRedirects(spec.url, ctrl.signal, authorize, validateCurrent)
    if (!res.ok) throw new Error(`${file}: HTTP ${res.status} for ${spec.url}`)

    // Reject on the declared length before writing anything: a redirect to a login/error page or a
    // swapped asset is caught here rather than after streaming half a gigabyte to disk.
    const header = res.headers.get('content-length')
    const declared = header === null ? Number.NaN : Number(header)
    if (Number.isFinite(declared) && declared !== spec.bytes) {
      const error = new Error(`${file}: server declared ${declared} bytes, expected ${spec.bytes}`)
      ctrl.abort(error)
      await res.body?.cancel(error).catch(() => {})
      throw error
    }
    if (!res.body) throw new Error(`${file}: response carried no body`)

    // `getReader()` rather than async iteration: it is the one traversal API every ReadableStream
    // implementation exposes, and it is what cli-installer.ts's download already uses.
    const reader = res.body.getReader()
    let receivedBytes = 0
    let completed = false
    const writer = createWriteStream(partial, { autoClose: true, emitClose: true })
    output = writer
    // Install this before pipeline starts: it may reject on a source error before the async fs.open
    // behind WriteStream completes. Removing the partial before 'close' can let that late open recreate it.
    outputClosed = new Promise<void>((resolve) => writer.once('close', resolve))
    arm(IDLE_TIMEOUT_MS, `${file}: stalled mid-download`)
    await pipeline(
      (async function* () {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) {
              completed = true
              return
            }
            if (validateCurrent && !validateCurrent()) throw new Error('local model authority changed during transfer')
            if (!value) continue
            if (receivedBytes + value.byteLength > spec.bytes) {
              const error = new Error(`${file}: response exceeded pinned ${spec.bytes} bytes`)
              ctrl.abort(error)
              throw error
            }
            receivedBytes += value.byteLength
            arm(IDLE_TIMEOUT_MS, `${file}: stalled mid-download`)
            onChunk(value.byteLength)
            yield value
          }
        } finally {
          if (!completed) await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      })(),
      writer
    )
    await outputClosed

    const size = statSync(partial).size
    if (size !== spec.bytes) throw new Error(`${file}: got ${size} bytes, expected ${spec.bytes}`)
    const digest = await sha256Of(partial)
    if (digest !== spec.sha256) {
      throw new Error(`${file}: sha256 ${digest.slice(0, 12)}… does not match the pinned ${spec.sha256.slice(0, 12)}…`)
    }
    // Only now is the file allowed to exist under its real name.
    if (authorize && !(await authorize())) throw new Error('local model authority changed before activation')
    await renameWhenFree(partial, dest, () => {
      if (validateCurrent && !validateCurrent()) throw new Error('local model authority changed before activation')
    })
  } catch (err) {
    ctrl.abort()
    if (output && outputClosed) {
      output.destroy()
      await outputClosed
    }
    rmSync(partial, { force: true })
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ensure both weight files are present and valid, downloading them if not.
 * Resolves true when the model is ready. Never throws — callers treat false as "Local unavailable".
 * Concurrent callers share one download rather than racing for the same files.
 */
export function ensureLocalModel(
  modelId: string,
  authorize?: () => Promise<boolean>,
  validateCurrent?: () => boolean
): Promise<boolean> {
  if (inFlight) return inFlight
  // Publish BEFORE the async work so the first localModels:list (Settings / onboarding, same tick as
  // boot) reads `downloading` instead of idle/`not-downloaded`. A missed first poll used to freeze
  // Settings on "Not downloaded yet" because it only re-armed while already `downloading`.
  if (state.status !== 'downloading' || state.modelId !== modelId) {
    state = { modelId, status: 'downloading', progress: 0 }
  }
  inFlight = run(modelId, authorize, validateCurrent).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function run(
  modelId: string,
  authorize?: () => Promise<boolean>,
  validateCurrent?: () => boolean
): Promise<boolean> {
  if ((authorize && !(await authorize())) || (validateCurrent && !validateCurrent())) {
    state = IDLE
    return false
  }
  let entry
  try {
    entry = getModel(modelId)
    assertRamOk(modelId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    state = { modelId, status: 'failed', progress: 0, error: message }
    return false
  }
  const paths = modelPaths(modelId)
  // Do this before constructing download destinations or touching any filesystem mutation. A damaged
  // signed/read-only bundle needs repair/reinstall, never deletion, fallback, or an in-app download.
  if (modelSource(modelId) === 'bundled') {
    try {
      await verifyIntegrity(modelId)
      state = IDLE
      return true
    } catch (err) {
      state = { modelId, status: 'failed', progress: 0, error: err instanceof Error ? err.message : String(err) }
      return false
    }
  }
  const files = [
    { key: 'gguf' as const, spec: entry.gguf, dest: paths.gguf },
    { key: 'mmproj' as const, spec: entry.mmproj, dest: paths.mmproj }
  ]

  const totalBytes = files.reduce((sum, f) => sum + f.spec.bytes, 0)
  let received = 0
  const publish = (status: LocalModelDownloadState['status'], error?: string): void => {
    state = {
      modelId,
      status,
      progress: totalBytes ? Math.min(1, received / totalBytes) : 0,
      ...(status === 'failed' && error ? { error } : {})
    }
  }

  const missing = []
  for (const f of files) {
    if (await alreadyValid(f.dest, f.spec)) received += f.spec.bytes
    else missing.push(f)
  }
  if (!missing.length) {
    state = IDLE
    return true
  }

  publish('downloading')
  auditLog('local.model.download_start', { modelId, files: missing.map((f) => f.key) })

  for (const f of missing) {
    const base = received
    let lastErr: unknown
    let ok = false
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !ok; attempt++) {
      try {
        received = base
        if ((authorize && !(await authorize())) || (validateCurrent && !validateCurrent())) {
          state = IDLE
          return false
        }
        await downloadOne(
          f.key,
          f.spec,
          f.dest,
          (n) => {
            received += n
            publish('downloading')
          },
          authorize,
          validateCurrent
        )
        ok = true
      } catch (err) {
        if ((authorize && !(await authorize())) || (validateCurrent && !validateCurrent())) {
          state = IDLE
          return false
        }
        lastErr = err
        received = base
        publish('downloading')
      }
    }
    if (!ok) {
      const error = lastErr instanceof Error ? lastErr.message : String(lastErr)
      auditLog('local.model.download_fail', {
        modelId,
        file: f.key,
        error
      })
      // Held at 'failed' rather than reset, because this is what Settings now reads: the card says the
      // fetch could not complete and names what has to be reachable, instead of the old "the bundled
      // model files are missing or incomplete — reinstall Métis", which no installer can satisfy
      // (MQA-187/191).
      publish('failed', error)
      return false
    }
  }

  auditLog('local.model.download_ok', { modelId })
  state = IDLE
  return true
}
