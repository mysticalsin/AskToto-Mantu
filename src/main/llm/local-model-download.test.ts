import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'

vi.mock('electron')
vi.mock('../logger', () => ({ auditLog: vi.fn(), mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const ramState = vi.hoisted(() => ({ totalMemBytes: 64 * 1024 ** 3 }))
// Free disk space is steerable the same way RAM is. Default is deliberately huge so every existing
// test behaves as before; only the preflight test lowers it.
const diskState = vi.hoisted(() => ({ freeBytes: 512 * 1024 ** 3 }))
const writeStreamState = vi.hoisted(() => ({
  factory: null as null | ((path: string) => unknown),
  onRemove: null as null | ((path: string) => void)
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    createWriteStream: (path: string, options?: Parameters<typeof actual.createWriteStream>[1]) => {
      const custom = writeStreamState.factory?.(path)
      return custom ? (custom as ReturnType<typeof actual.createWriteStream>) : actual.createWriteStream(path, options)
    },
    rmSync: (path: Parameters<typeof actual.rmSync>[0], options?: Parameters<typeof actual.rmSync>[1]) => {
      writeStreamState.onRemove?.(String(path))
      return actual.rmSync(path, options)
    },
    statfsSync: () => ({ bsize: 4096, bavail: Math.floor(diskState.freeBytes / 4096) })
  }
})
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, totalmem: () => ramState.totalMemBytes }
})

import { app, net } from 'electron'
import { ensureLocalModel, localModelDownloadState, shouldFetchWeights } from './local-model-download'
import { listModels, modelPaths, type LocalModelEntry } from './local-models'

const REPO_ROOT = join(__dirname, '..', '..', '..')
const source = readFileSync(join(REPO_ROOT, 'src', 'main', 'llm', 'local-model-download.ts'), 'utf8')

/**
 * The weights are no longer shipped inside the installer, so this module is now the ONLY place
 * installed application code fetches model bytes from the network. Bundling used to provide the
 * supply-chain guarantee; these checks are what replace it. The integrity rules are asserted at source
 * level on purpose — the real download is ~763 MB and a unit test must not perform it — while transport
 * and download state are exercised for real against a stubbed net.fetch.
 */
describe('local model first-run downloader', () => {
  it('verifies the pinned sha256 and refuses to keep a mismatch', () => {
    expect(source).toMatch(/sha256/)
    // A mismatching download must be removed, never left where a later run would trust its presence.
    expect(source).toMatch(/does not match the pinned/)
    expect(source).toMatch(/rmSync\(partial, \{ force: true \}\)/)
  })

  it('checks the declared Content-Length before writing any bytes', () => {
    // Catches a redirect to a login/error page or a swapped asset without streaming it to disk first.
    expect(source).toMatch(/content-length/)
    expect(source).toMatch(/server declared/)
  })

  it('writes to a .partial file and renames only after verification', () => {
    const partialIdx = source.indexOf('`${dest}.partial`')
    const renameIdx = source.indexOf('renameWhenFree(partial, dest')
    const shaCheckIdx = source.indexOf('does not match the pinned')
    expect(partialIdx).toBeGreaterThan(-1)
    expect(renameIdx).toBeGreaterThan(-1)
    // The rename must come AFTER the hash comparison, or a tampered file briefly exists under the real
    // name and a crash in between would leave it there permanently.
    expect(renameIdx).toBeGreaterThan(shaCheckIdx)
  })

  it('never throws — a failed download must not break app startup', () => {
    // Métis Local is one route among several. Offline, proxied, or disk-full machines keep working on
    // the cloud/CLI routes and retry next launch.
    expect(source).toMatch(/Resolves true when the model is ready\. Never throws/)
    expect(source).toMatch(/return false/)
  })

  it('deduplicates concurrent callers instead of racing for the same files', () => {
    expect(source).toMatch(/if \(inFlight\) return inFlight/)
  })

  it('follows Hugging Face CDN redirects instead of pinning the 302 body', () => {
    expect(source).toMatch(/function fetchFollowingRedirects/)
    expect(source).toMatch(/too many redirects/)
    expect(source).toMatch(/refusing non-https redirect/)
  })

  it('MQA-185 — routes the weight fetch through the proxy-aware transport, never node:https', () => {
    // node:https honours neither HTTP(S)_PROXY nor the OS/PAC proxy, and install-proxy.ts's
    // setGlobalDispatcher only rebinds undici's fetch. A node:https request here is the one outbound
    // call in the main process a corporate proxy cannot carry — on the only path to the weights.
    expect(source).toMatch(/import \{ appFetch \} from '\.\.\/net\/app-request'/)
    expect(source).toMatch(/appFetch\(current/)
    expect(source).not.toMatch(/from 'node:https'/)
    expect(source).not.toMatch(/from 'node:http'/)
    // No plaintext URL for weights, in any form.
    expect(source).not.toMatch(/http:\/\/[a-z]/i)
  })

  it('MQA-185 — keeps a rolling idle deadline, which net.fetch does not give for free', () => {
    // node:https had res.setTimeout for a connection that goes quiet mid-transfer. A Response body has
    // no equivalent, so dropping it while changing transport would silently remove a real protection.
    expect(source).toMatch(/stalled mid-download/)
    expect(source).toMatch(/AbortController/)
  })
})

// ─── Behavioural: transport, download state, and the boot eligibility gate ───────────────────────────

const CHUNK_A = Buffer.from('weights-part-one')
const CHUNK_B = Buffer.from('weights-part-two')
const GGUF = Buffer.concat([CHUNK_A, CHUNK_B])
const MMPROJ = Buffer.from('mmproj-bytes')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

class DelayedOpenWriteStream extends Writable {
  private fd: number | undefined

  constructor(
    private readonly filePath: string,
    private readonly openGate: Promise<void>,
    private readonly onConstruct: () => void
  ) {
    super({ autoDestroy: true, emitClose: true })
  }

  override _construct(callback: (error?: Error | null) => void): void {
    this.onConstruct()
    void this.openGate.then(
      () => {
        try {
          this.fd = openSync(this.filePath, 'w')
          callback()
        } catch (error) {
          callback(error instanceof Error ? error : new Error(String(error)))
        }
      },
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)))
    )
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    try {
      if (this.fd === undefined) throw new Error('write started before delayed open completed')
      writeSync(this.fd, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, _encoding))
      callback()
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)))
    }
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    try {
      if (this.fd !== undefined) {
        closeSync(this.fd)
        this.fd = undefined
      }
      callback(error)
    } catch (closeError) {
      callback(closeError instanceof Error ? closeError : new Error(String(closeError)))
    }
  }
}

const TEST_ENTRY: LocalModelEntry = {
  id: 'superwhisper-s1-mini',
  label: 'Superwhisper S1-mini',
  minTotalRamGB: 8,
  ctxSize: 4096,
  gguf: { bytes: GGUF.length, sha256: sha(GGUF), url: 'https://huggingface.co/test/model.gguf' },
  mmproj: { bytes: MMPROJ.length, sha256: sha(MMPROJ), url: 'https://huggingface.co/test/mmproj.gguf' }
}

vi.mock('./local-models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./local-models')>()
  return { ...actual, getModel: vi.fn(() => TEST_ENTRY) }
})

function bodyOf(chunks: Buffer[]): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(new Uint8Array(chunks[i++]))
      else c.close()
    }
  })
}

function responseOf(chunks: Buffer[], total: number | null): unknown {
  return {
    ok: true,
    status: 200,
    headers: total === null ? new Headers() : new Headers({ 'content-length': String(total) }),
    body: bodyOf(chunks)
  }
}

describe('MQA-185/186 — the first-run fetch is proxy-aware and observable', () => {
  let userData: string
  const mockGetPath = app.getPath as ReturnType<typeof vi.fn>
  const mockFetch = net.fetch as unknown as ReturnType<typeof vi.fn>

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-dl-test-'))
    mockGetPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    ramState.totalMemBytes = 64 * 1024 ** 3
    // Reset per test: the preflight test lowers this and must not leak into its neighbours.
    diskState.freeBytes = 512 * 1024 ** 3
    writeStreamState.factory = null
    writeStreamState.onRemove = null
    mockFetch.mockReset()
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
  })

  it('does not start a weight request after the fresh authority check is revoked', async () => {
    const authorized = vi.fn(async () => false)
    await expect(ensureLocalModel('superwhisper-s1-mini', authorized)).resolves.toBe(false)
    expect(authorized).toHaveBeenCalledOnce()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(localModelDownloadState().status).toBe('idle')
  })

  it('does not activate a completed partial when authority changes as the async check returns', async () => {
    let valid = true
    let checks = 0
    mockFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('model.gguf') ? responseOf([CHUNK_A, CHUNK_B], GGUF.length) : responseOf([MMPROJ], MMPROJ.length)
      )
    )
    const authorized = vi.fn(async () => {
      checks += 1
      if (checks === 4) queueMicrotask(() => (valid = false))
      return true
    })
    const paths = modelPaths('superwhisper-s1-mini')
    await expect(ensureLocalModel('superwhisper-s1-mini', authorized, () => valid)).resolves.toBe(false)
    expect(mockFetch).toHaveBeenCalledOnce()
    expect(existsSync(paths.gguf)).toBe(false)
    expect(existsSync(`${paths.gguf}.partial`)).toBe(false)
  })

  it('MQA-185 — fetches the weights over Electron net.fetch so a corporate proxy can carry them', async () => {
    mockFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('model.gguf') ? responseOf([CHUNK_A, CHUNK_B], GGUF.length) : responseOf([MMPROJ], MMPROJ.length)
      )
    )

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(true)

    const omitted = expect.objectContaining({ credentials: 'omit' })
    expect(mockFetch).toHaveBeenCalledWith('https://huggingface.co/test/model.gguf', omitted)
    expect(mockFetch).toHaveBeenCalledWith('https://huggingface.co/test/mmproj.gguf', omitted)
    const paths = modelPaths('superwhisper-s1-mini')
    expect(readFileSync(paths.gguf)).toEqual(GGUF)
    expect(readFileSync(paths.mmproj)).toEqual(MMPROJ)
  })

  it('MQA-186/187 — a failed fetch reports itself as a failed download, not as missing files', async () => {
    mockFetch.mockRejectedValue(new Error('connect ETIMEDOUT'))

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(false)

    expect(localModelDownloadState()).toMatchObject({
      modelId: 'superwhisper-s1-mini',
      status: 'failed',
      error: expect.stringMatching(/ETIMEDOUT/)
    })
    expect(listModels(localModelDownloadState())[0]).toMatchObject({
      ready: false,
      unavailableReason: 'download-failed',
      downloadError: expect.stringMatching(/ETIMEDOUT/)
    })
  })

  // Filling a startup volume to zero does not fail politely. Observed 2026-08-24 on a volume at 98%:
  // Chromium CHECK()s on a failed write and aborts with SIGTRAP, and the Crashpad handler that would
  // report it dies the same way — three separate Electron binaries and the crash handler itself all
  // died with `brk 0` within seconds of launch, with no dialog and no log. The module contract always
  // promised a machine "short on disk simply keeps using the cloud/CLI routes"; nothing enforced it,
  // and the only disk check ran AFTER the volume was already full. At 3.58 GB (Qwen3.5 4B, up from
  // 763 MB) that gap stopped being theoretical.
  it('refuses the download when the volume cannot hold it, without touching the network', async () => {
    // Enough for the weights themselves but not for weights + headroom.
    diskState.freeBytes = GGUF.length + 1024
    mockFetch.mockResolvedValue(responseOf([GGUF], GGUF.length))

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(false)

    // The point of a PREflight: no request is issued at all, so nothing is streamed to a full disk.
    expect(mockFetch).not.toHaveBeenCalled()
    expect(localModelDownloadState()).toMatchObject({ modelId: 'superwhisper-s1-mini', status: 'failed' })
    expect(listModels(localModelDownloadState())[0]).toMatchObject({
      ready: false,
      unavailableReason: 'insufficient-disk',
      downloadError: expect.stringMatching(/not enough free disk/i)
    })
  })

  it('proceeds when free space cannot be measured, rather than blocking a download that would work', () => {
    // Unmeasurable is not insufficient. If statfs throws — an exotic filesystem, a path that vanished
    // between mkdir and the check — the download proceeds. The post-write size and SHA-256 checks
    // still guard the result, so failing open here cannot let a bad file be kept.
    const modelsSrc = readFileSync(join(REPO_ROOT, 'src', 'main', 'llm', 'local-models.ts'), 'utf8')
    expect(modelsSrc).toContain('statfsSync(dir)')
    const probe = modelsSrc.slice(modelsSrc.indexOf('export function volumeFreeBytes'))
    const body = probe.slice(
      0,
      modelsSrc.indexOf('export function diskShortageFor') - modelsSrc.indexOf('export function volumeFreeBytes')
    )
    expect(body).toContain('catch {')
    expect(body).toContain('return null')
    expect(modelsSrc).toMatch(/if \(freeBytes === null\) return/)
  })

  it('MQA-186 — reports real progress while the transfer is in flight', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let sawFirstChunk: () => void = () => {}
    const firstChunk = new Promise<void>((r) => {
      sawFirstChunk = r
    })

    mockFetch.mockImplementation((url: string) => {
      if (!url.endsWith('model.gguf')) return Promise.resolve(responseOf([MMPROJ], MMPROJ.length))
      let stage = 0
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(GGUF.length) }),
        body: new ReadableStream<Uint8Array>({
          async pull(c) {
            if (stage === 0) {
              stage = 1
              c.enqueue(new Uint8Array(CHUNK_A))
              sawFirstChunk()
              return
            }
            if (stage === 1) {
              stage = 2
              await gate
              c.enqueue(new Uint8Array(CHUNK_B))
              return
            }
            c.close()
          }
        })
      })
    })

    const done = ensureLocalModel('superwhisper-s1-mini')
    await firstChunk
    await new Promise((r) => setTimeout(r, 20))

    const mid = localModelDownloadState()
    expect(mid.status).toBe('downloading')
    expect(mid.progress).toBeGreaterThan(0)
    expect(mid.progress).toBeLessThan(1)
    expect(listModels(mid)[0]).toMatchObject({ ready: false, unavailableReason: 'downloading' })
    expect(listModels(mid)[0].downloadProgress).toBeGreaterThan(0)

    release()
    await expect(done).resolves.toBe(true)
    expect(localModelDownloadState().status).toBe('idle')
  })

  it('MQA-186 — does not fetch onto a machine that can never load it', () => {
    ramState.totalMemBytes = 4 * 1024 ** 3
    expect(shouldFetchWeights('superwhisper-s1-mini')).toBe(false)
    ramState.totalMemBytes = 8 * 1024 ** 3
    expect(shouldFetchWeights('superwhisper-s1-mini')).toBe(true)
  })

  it('MQA-186 — Local AI enabled does not gate the download (bytes land whenever the app opens)', () => {
    // Routing stays off by default; the transfer still runs so enabling Local later is instant.
    expect(shouldFetchWeights('superwhisper-s1-mini')).toBe(true)
  })

  it('MQA-186 — an advertised 8 GB machine (7.45 GiB raw) still fetches the compact model', () => {
    ramState.totalMemBytes = 8e9
    expect(shouldFetchWeights('superwhisper-s1-mini')).toBe(true)
    expect(shouldFetchWeights('mistral-voxtral-4b')).toBe(false)
    ramState.totalMemBytes = 15.5 * 1024 ** 3
    expect(shouldFetchWeights('mistral-voxtral-4b')).toBe(true)
  })

  it('publishes downloading synchronously so Settings/onboarding never see a silent idle skip', async () => {
    mockFetch.mockRejectedValue(new Error('aborted by test'))
    const done = ensureLocalModel('superwhisper-s1-mini')
    expect(localModelDownloadState()).toMatchObject({ modelId: 'superwhisper-s1-mini', status: 'downloading' })
    expect(listModels(localModelDownloadState())[0]).toMatchObject({
      unavailableReason: 'downloading'
    })
    await expect(done).resolves.toBe(false)
  })

  it('follows a Hugging Face 302 to the CDN instead of treating the redirect body as the weights', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url === 'https://huggingface.co/test/model.gguf') {
        return Promise.resolve({
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://cdn.example/model.gguf',
            'content-length': '1032'
          }),
          body: null
        })
      }
      if (url === 'https://cdn.example/model.gguf') {
        return Promise.resolve(responseOf([CHUNK_A, CHUNK_B], GGUF.length))
      }
      if (url === 'https://huggingface.co/test/mmproj.gguf') {
        return Promise.resolve({
          ok: false,
          status: 302,
          headers: new Headers({
            location: 'https://cdn.example/mmproj.gguf',
            'content-length': '978'
          }),
          body: null
        })
      }
      return Promise.resolve(responseOf([MMPROJ], MMPROJ.length))
    })

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(true)
    expect(mockFetch).toHaveBeenCalledWith('https://huggingface.co/test/model.gguf', expect.anything())
    expect(mockFetch).toHaveBeenCalledWith('https://cdn.example/model.gguf', expect.anything())
    expect(mockFetch).toHaveBeenCalledWith('https://cdn.example/mmproj.gguf', expect.anything())
  })

  it('MQA-186 — an already-provisioned model reports idle, not downloading', async () => {
    const paths = modelPaths('superwhisper-s1-mini')
    mkdirSync(paths.dir, { recursive: true })
    writeFileSync(paths.gguf, GGUF)
    writeFileSync(paths.mmproj, MMPROJ)

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(true)
    expect(net.fetch).not.toHaveBeenCalled()
    expect(localModelDownloadState()).toMatchObject({ status: 'idle' })
    expect(existsSync(`${paths.gguf}.partial`)).toBe(false)
  })

  it.each([
    ['missing Content-Length', null],
    ['matching Content-Length', MMPROJ.length]
  ] as const)('stops an oversized %s stream at the pinned byte count and preserves the prior destination', async (_label, headerBytes) => {
    const paths = modelPaths('superwhisper-s1-mini')
    mkdirSync(paths.dir, { recursive: true })
    writeFileSync(paths.gguf, GGUF)
    const previousTarget = Buffer.from('previous mmproj artifact')
    writeFileSync(paths.mmproj, previousTarget)

    const consumedByAttempt: number[] = []
    const cancelledAttempts: boolean[] = []
    const responseBodies: ReadableStream<Uint8Array>[] = []
    mockFetch.mockImplementation((url: string) => {
      if (url.endsWith('model.gguf')) return Promise.resolve(responseOf([CHUNK_A, CHUNK_B], GGUF.length))
      const attempt = consumedByAttempt.length
      consumedByAttempt.push(0)
      cancelledAttempts.push(false)
      let chunkIndex = 0
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const chunks = [Buffer.alloc(MMPROJ.length - 1, 1), Buffer.from('cd'), Buffer.from('ef')]
            if (chunkIndex < chunks.length) {
              consumedByAttempt[attempt] += 1
              controller.enqueue(new Uint8Array(chunks[chunkIndex++]))
            } else controller.close()
          },
          cancel() {
            cancelledAttempts[attempt] = true
          }
        },
        { highWaterMark: 0 }
      )
      responseBodies.push(body)
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: headerBytes === null ? new Headers() : new Headers({ 'content-length': String(headerBytes) }),
        body
      })
    })

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(false)

    // Local model downloads retry three times. Each response yields one fitting chunk and one
    // over-limit chunk, then its reader is cancelled before a third chunk can be consumed.
    expect(consumedByAttempt).toEqual([2, 2, 2])
    expect(cancelledAttempts).toEqual([true, true, true])
    expect(readFileSync(paths.gguf)).toEqual(GGUF)
    expect(readFileSync(paths.mmproj)).toEqual(previousTarget)
    expect(responseBodies.every((body) => !body.locked)).toBe(true)
    expect(existsSync(`${paths.mmproj}.partial`)).toBe(false)
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('accepts an exact-size chunked response without Content-Length', async () => {
    mockFetch.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('model.gguf') ? responseOf([CHUNK_A, CHUNK_B], null) : responseOf([MMPROJ], null))
    )

    await expect(ensureLocalModel('superwhisper-s1-mini')).resolves.toBe(true)
    const paths = modelPaths('superwhisper-s1-mini')
    expect(readFileSync(paths.gguf)).toEqual(GGUF)
    expect(readFileSync(paths.mmproj)).toEqual(MMPROJ)
    expect(existsSync(`${paths.gguf}.partial`)).toBe(false)
  })

  it('waits for an asynchronously opening writer to close before cleaning an overrun partial', async () => {
    const paths = modelPaths('superwhisper-s1-mini')
    mkdirSync(paths.dir, { recursive: true })
    writeFileSync(paths.gguf, GGUF)

    let beginOpen: () => void = () => {}
    const openStarted = new Promise<void>((resolve) => {
      beginOpen = resolve
    })
    let releaseOpen: () => void = () => {}
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve
    })
    let cancelBody: () => void = () => {}
    const bodyCancelled = new Promise<void>((resolve) => {
      cancelBody = resolve
    })
    let bodyIndex = 0
    const oversizedBody = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunks = [Buffer.alloc(MMPROJ.length - 1, 1), Buffer.from('cd')]
          if (bodyIndex < chunks.length) controller.enqueue(new Uint8Array(chunks[bodyIndex++]))
          else controller.close()
        },
        cancel() {
          cancelBody()
        }
      },
      { highWaterMark: 0 }
    )
    let mmprojRequests = 0
    mockFetch.mockImplementation((url: string) =>
      url.endsWith('model.gguf')
        ? Promise.resolve(responseOf([CHUNK_A, CHUNK_B], GGUF.length))
        : ++mmprojRequests === 1
          ? Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-length': String(MMPROJ.length) }),
              body: oversizedBody
            })
          : Promise.reject(new Error('retry stopped for delayed-open test'))
    )

    let writerCreated = false
    let writerClosed = false
    let delayedWriter: DelayedOpenWriteStream | undefined
    let resolveWriterClosed: () => void = () => {}
    const delayedWriterClosed = new Promise<void>((resolve) => {
      resolveWriterClosed = resolve
    })
    const partialRemovalsWriterClosed: boolean[] = []
    writeStreamState.onRemove = (path) => {
      if (writerCreated && path === `${paths.mmproj}.partial`) partialRemovalsWriterClosed.push(writerClosed)
    }
    let firstWriter = true
    writeStreamState.factory = (path) => {
      if (!firstWriter) return undefined
      firstWriter = false
      writerCreated = true
      delayedWriter = new DelayedOpenWriteStream(path, openGate, beginOpen)
      delayedWriter.once('close', () => {
        writerClosed = true
        resolveWriterClosed()
      })
      return delayedWriter as unknown as ReturnType<typeof import('node:fs').createWriteStream>
    }

    const download = ensureLocalModel('superwhisper-s1-mini')
    try {
      await openStarted
      await bodyCancelled
      // Flush pipeline's nextTick error delivery while the fake fs.open remains gated. A premature
      // cleanup is recorded before release; the fixed path waits for this writer's close first.
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(partialRemovalsWriterClosed).toEqual([])
      releaseOpen()
      await expect(download).resolves.toBe(false)
      await delayedWriterClosed
    } finally {
      releaseOpen()
      if (delayedWriter) await delayedWriterClosed
      await download
    }

    expect(partialRemovalsWriterClosed.length).toBeGreaterThan(0)
    expect(partialRemovalsWriterClosed).not.toContain(false)
    expect(existsSync(`${paths.mmproj}.partial`)).toBe(false)
  })
})
