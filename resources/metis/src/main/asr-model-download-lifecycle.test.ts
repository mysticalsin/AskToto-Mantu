import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AsrModelSpec } from './asr-model-manifest'

const electron = vi.hoisted(() => {
  const profile = { path: '/tmp/metis-asr-lifecycle-profile' }
  return {
    profile,
    app: { getPath: () => profile.path },
    net: { fetch: vi.fn() }
  }
})
vi.mock('electron', () => electron)
vi.mock('./logger', () => ({ mainLog: { warn: vi.fn(), info: vi.fn() } }))

type Downloader = typeof import('./asr-model-download')

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const SPEC_A: AsrModelSpec = {
  id: 'fixture/lifecycle-a',
  revision: '0123456789012345678901234567890123456789',
  files: [
    { path: 'a1.bin', bytes: 3, sha256: sha256('abc') },
    { path: 'a2.bin', bytes: 2, sha256: sha256('xy') }
  ]
}

const SPEC_B: AsrModelSpec = {
  id: 'fixture/lifecycle-b',
  revision: '0123456789012345678901234567890123456789',
  files: [{ path: 'b1.bin', bytes: 4, sha256: sha256('beta') }]
}

const CONTENT: Record<string, string> = { 'a1.bin': 'abc', 'a2.bin': 'xy', 'b1.bin': 'beta' }

/** A response whose body is complete immediately. */
function instant(text: string): unknown {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.close()
      }
    })
  }
}

/**
 * A response that sends its first byte and then stalls until `release()`. Like a real fetch, aborting the
 * request signal errors the body, so a downloader that wires its cancellation through reacts to it.
 */
function held(text: string, signal: AbortSignal | undefined): { response: unknown; release: () => void } {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let ended = false
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      c.enqueue(new TextEncoder().encode(text.slice(0, 1)))
    }
  })
  signal?.addEventListener('abort', () => {
    if (ended) return
    ended = true
    controller.error(signal.reason ?? new Error('aborted'))
  })
  return {
    response: { ok: true, status: 200, headers: new Headers(), body },
    release: () => {
      if (ended) return
      ended = true
      controller.enqueue(new TextEncoder().encode(text.slice(1)))
      controller.close()
    }
  }
}

describe('high-tier ASR download lifecycle', () => {
  let root: string
  let mod: Downloader
  let releaseHeld: (() => void) | undefined

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'metis-asr-lifecycle-'))
    electron.profile.path = root
    electron.net.fetch.mockReset()
    releaseHeld = undefined
    vi.resetModules()
    mod = await import('./asr-model-download')
  })

  afterEach(() => {
    releaseHeld?.()
    rmSync(root, { recursive: true, force: true })
  })

  /** Serves every file instantly except the first file of SPEC_A, which stalls after one byte. */
  function serveWithHeldFirstFile(): void {
    electron.net.fetch.mockImplementation(async (url: string, init?: { signal?: AbortSignal }) => {
      const name = url.slice(url.lastIndexOf('/') + 1)
      if (name === 'a1.bin' && !releaseHeld) {
        const h = held(CONTENT[name], init?.signal)
        releaseHeld = h.release
        return h.response
      }
      return instant(CONTENT[name])
    })
  }

  it('Remove during a download leaves idle state, nothing on disk, and no further fetches', async () => {
    serveWithHeldFirstFile()
    const run = mod.ensureHighTierAsrModel(SPEC_A)
    await vi.waitFor(() => expect(mod.asrModelDownloadState().progress).toBeGreaterThan(0))
    expect(mod.asrModelDownloadState().status).toBe('downloading')

    const removal = Promise.resolve(mod.removeHighTierAsrModel(SPEC_A))
    // The transfer finishing late (or being cut by the abort) must not resurrect anything.
    releaseHeld?.()
    await removal
    await run

    expect(mod.asrModelDownloadState()).toEqual({ status: 'idle', progress: 0 })
    expect(existsSync(mod.asrModelDir(SPEC_A))).toBe(false)
    expect(electron.net.fetch).toHaveBeenCalledTimes(1)
  })

  it('ensure for a different spec does not join the run for another spec', async () => {
    serveWithHeldFirstFile()
    const runA = mod.ensureHighTierAsrModel(SPEC_A)
    await vi.waitFor(() => expect(mod.asrModelDownloadState().progress).toBeGreaterThan(0))

    const runB = mod.ensureHighTierAsrModel(SPEC_B)
    expect(runB).not.toBe(runA)

    releaseHeld?.()
    await expect(runA).resolves.toBe(true)
    await expect(runB).resolves.toBe(true)
    expect(await mod.isHighTierAsrModelReady(SPEC_B, join(root, 'asr-models'))).toBe(true)
  })

  it('ensure for the same spec still shares one transfer', async () => {
    serveWithHeldFirstFile()
    const first = mod.ensureHighTierAsrModel(SPEC_A)
    await vi.waitFor(() => expect(mod.asrModelDownloadState().progress).toBeGreaterThan(0))
    const second = mod.ensureHighTierAsrModel(SPEC_A)
    releaseHeld?.()
    await expect(first).resolves.toBe(true)
    await expect(second).resolves.toBe(true)
    expect(electron.net.fetch).toHaveBeenCalledTimes(2)
  })
})
