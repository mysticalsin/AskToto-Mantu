import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AsrModelSpec } from './asr-model-manifest'

const electron = vi.hoisted(() => {
  const profile = { path: '/tmp/metis-asr-test-profile' }
  return {
    profile,
    app: { getPath: () => profile.path },
    net: { fetch: vi.fn() }
  }
})
vi.mock('electron', () => electron)
vi.mock('./logger', () => ({ mainLog: { warn: vi.fn(), info: vi.fn() } }))

import {
  asrModelDownloadState,
  ensureHighTierAsrModel,
  isHighTierAsrModelReady,
  removeHighTierAsrModel
} from './asr-model-download'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const FIXTURE: AsrModelSpec = {
  id: 'fixture/whisper-large',
  revision: '0123456789012345678901234567890123456789',
  files: [
    { path: 'onnx/encoder.onnx', bytes: 3, sha256: sha256('abc') },
    { path: 'tokenizer.json', bytes: 2, sha256: sha256('xy') }
  ]
}

describe('isHighTierAsrModelReady', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-high-tier-files-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function write(path: string, bytes: string): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
  }

  it('requires every pinned high-tier file to match its size and digest, not just the model directory', async () => {
    const dir = join(root, ...FIXTURE.id.split('/'))
    mkdirSync(dir, { recursive: true })
    await expect(isHighTierAsrModelReady(FIXTURE, root)).resolves.toBe(false)

    write(join(dir, 'onnx', 'encoder.onnx'), 'abc')
    await expect(isHighTierAsrModelReady(FIXTURE, root)).resolves.toBe(false)

    write(join(dir, 'tokenizer.json'), 'x')
    await expect(isHighTierAsrModelReady(FIXTURE, root)).resolves.toBe(false)

    write(join(dir, 'tokenizer.json'), 'xy')
    await expect(isHighTierAsrModelReady(FIXTURE, root)).resolves.toBe(true)
  })

  it('rejects same-length tampering', async () => {
    const dir = join(root, ...FIXTURE.id.split('/'))
    write(join(dir, 'onnx', 'encoder.onnx'), 'bad')
    write(join(dir, 'tokenizer.json'), 'xy')

    await expect(isHighTierAsrModelReady(FIXTURE, root)).resolves.toBe(false)
  })
})

describe('high-tier ASR downloader byte bounds', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-asr-download-'))
    electron.profile.path = root
    electron.net.fetch.mockReset()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function response(chunks: string[], contentLength?: number): unknown {
    let index = 0
    const headers =
      contentLength === undefined ? new Headers() : new Headers({ 'content-length': String(contentLength) })
    return {
      ok: true,
      status: 200,
      headers,
      body: new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (index < chunks.length) controller.enqueue(new TextEncoder().encode(chunks[index++]))
            else controller.close()
          }
        },
        { highWaterMark: 0 }
      )
    }
  }

  it.each([
    ['missing Content-Length', undefined],
    ['matching Content-Length', 2]
  ] as const)('cancels an oversized %s response before consuming further bytes', async (_label, headerBytes) => {
    const modelDir = join(root, 'asr-models', ...FIXTURE.id.split('/'))
    const priorFile = join(modelDir, 'onnx', 'encoder.onnx')
    mkdirSync(dirname(priorFile), { recursive: true })
    writeFileSync(priorFile, 'abc')
    const partialFile = join(modelDir, 'tokenizer.json.partial')
    let consumed = 0
    let cancelled = false
    let index = 0
    const chunks = ['x', 'yz', 'more']
    const responseBody = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (index < chunks.length) {
            consumed += 1
            controller.enqueue(new TextEncoder().encode(chunks[index++]))
          } else controller.close()
        },
        cancel() {
          cancelled = true
        }
      },
      { highWaterMark: 0 }
    )
    electron.net.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: headerBytes === undefined ? new Headers() : new Headers({ 'content-length': String(headerBytes) }),
      body: responseBody
    })

    await expect(ensureHighTierAsrModel(FIXTURE)).resolves.toBe(false)

    expect(consumed).toBe(2)
    expect(cancelled).toBe(true)
    expect(responseBody.locked).toBe(false)
    expect(readFileSync(priorFile, 'utf8')).toBe('abc')
    expect(existsSync(partialFile)).toBe(false)
    expect(readdirSync(modelDir, { recursive: true }).map(String).filter((name) => name.includes('partial'))).toEqual(
      []
    )
    expect(electron.net.fetch).toHaveBeenCalledTimes(1)
  })

  it('accepts an exact-size chunked response without Content-Length and verifies its digest', async () => {
    electron.net.fetch.mockResolvedValueOnce(response(['abc'])).mockResolvedValueOnce(response(['xy']))

    await expect(ensureHighTierAsrModel(FIXTURE)).resolves.toBe(true)
    expect(await isHighTierAsrModelReady(FIXTURE, join(root, 'asr-models'))).toBe(true)
    expect(electron.net.fetch).toHaveBeenCalledTimes(2)
  })

  it('a removal during the transfer does not adopt the model or block the next download', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let fetchCount = 0
    electron.net.fetch.mockImplementation(async () => {
      fetchCount += 1
      if (fetchCount === 1) await gate
      return response(fetchCount === 1 ? ['abc'] : ['xy'])
    })
    const pending = ensureHighTierAsrModel(FIXTURE)
    await vi.waitFor(() => expect(asrModelDownloadState().status).toBe('downloading'))
    removeHighTierAsrModel(FIXTURE)
    release()
    await expect(pending).resolves.toBe(false)
    expect(asrModelDownloadState()).toEqual({ status: 'idle', progress: 0 })
    const modelDir = join(root, 'asr-models', ...FIXTURE.id.split('/'))
    expect(existsSync(join(modelDir, 'tokenizer.json'))).toBe(false)
    expect(existsSync(join(modelDir, 'onnx', 'encoder.onnx'))).toBe(false)

    electron.net.fetch.mockReset()
    electron.net.fetch.mockResolvedValueOnce(response(['abc'])).mockResolvedValueOnce(response(['xy']))
    await expect(ensureHighTierAsrModel(FIXTURE)).resolves.toBe(true)
    expect(electron.net.fetch).toHaveBeenCalledTimes(2)
    expect(asrModelDownloadState()).toEqual({ status: 'ready', progress: 1 })
  })

  it('a stalled transfer ends when its idle timer fires', async () => {
    let sawRead: () => void = () => undefined
    const readGate = new Promise<void>((resolve) => {
      sawRead = resolve
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    electron.net.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '3' }),
      body: new ReadableStream<Uint8Array>({
        pull() {
          sawRead()
          return new Promise(() => undefined)
        }
      })
    })
    const pending = ensureHighTierAsrModel(FIXTURE)
    const entered = readGate.then(() => 'in-read' as const)
    try {
      let reading = false
      for (let i = 0; i < 40 && !reading; i++) {
        const step = await Promise.race([entered, vi.advanceTimersByTimeAsync(0).then(() => 'tick' as const)])
        reading = step === 'in-read'
      }
      expect(reading).toBe(true)
      await vi.advanceTimersByTimeAsync(120_000)
      vi.useRealTimers()
      const outcome = await Promise.race([
        pending,
        new Promise<'still-pending'>((resolve) => setTimeout(() => resolve('still-pending'), 500))
      ])
      expect(outcome).toBe(false)
      expect(asrModelDownloadState().status).toBe('error')
      expect(asrModelDownloadState().error ?? '').toMatch(/connection|try again/i)
      expect(asrModelDownloadState().error ?? '').not.toMatch(/onnx|encoder/)
    } finally {
      vi.useRealTimers()
      removeHighTierAsrModel(FIXTURE)
      await Promise.race([pending.catch(() => false), Promise.resolve()])
    }
  })

  it('cleanup from a removed transfer does not erase the next transfer', async () => {
    let fetchCount = 0
    let firstReading: () => void = () => undefined
    const firstGate = new Promise<void>((resolve) => {
      firstReading = resolve
    })
    let releaseFirst: () => void = () => undefined
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let pushSecond: ((bytes: Uint8Array | null) => void) | undefined
    let secondReading: () => void = () => undefined
    const secondGate = new Promise<void>((resolve) => {
      secondReading = resolve
    })
    electron.net.fetch.mockImplementation(async () => {
      fetchCount += 1
      if (fetchCount === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': '3' }),
          body: new ReadableStream<Uint8Array>({
            pull(controller) {
              firstReading()
              return firstHeld.then(() => {
                controller.enqueue(new TextEncoder().encode('abc'))
                controller.close()
              })
            }
          })
        }
      }
      if (fetchCount === 2) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': '3' }),
          body: new ReadableStream<Uint8Array>({
            pull(controller) {
              secondReading()
              return new Promise<void>((resolve) => {
                pushSecond = (bytes) => {
                  if (bytes) controller.enqueue(bytes)
                  else controller.close()
                  resolve()
                }
              })
            }
          })
        }
      }
      return response(['xy'])
    })
    const first = ensureHighTierAsrModel(FIXTURE)
    await firstGate
    removeHighTierAsrModel(FIXTURE)
    const second = ensureHighTierAsrModel(FIXTURE)
    try {
      await secondGate
      releaseFirst()
      await expect(first).resolves.toBe(false)
      const push = (bytes: Uint8Array | null): void => {
        try {
          pushSecond?.(bytes)
        } catch {
          // The consumer cancels the stream if this chunk hits a file the removed transfer deleted.
        }
      }
      push(new TextEncoder().encode('abc'))
      push(null)
      await expect(second).resolves.toBe(true)
      expect(await isHighTierAsrModelReady(FIXTURE, join(root, 'asr-models'))).toBe(true)
    } finally {
      releaseFirst()
      try {
        pushSecond?.(null)
      } catch {
        // The stream may already be closed once the successor has the chunk it needs.
      }
      await Promise.allSettled([first, second])
    }
  })
})
