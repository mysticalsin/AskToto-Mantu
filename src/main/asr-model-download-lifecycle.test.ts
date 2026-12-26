/**
 * Remove stops an in-flight high-tier model download. A late transfer must not recreate the directory
 * or leave Settings on "downloading".
 */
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

import {
  asrModelDir,
  asrModelDownloadState,
  ensureHighTierAsrModel,
  removeHighTierAsrModel
} from './asr-model-download'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const SPEC: AsrModelSpec = {
  id: 'fixture/lifecycle',
  revision: '0123456789012345678901234567890123456789',
  files: [{ path: 'a.bin', bytes: 3, sha256: sha256('abc') }]
}

function held(text: string, signal: AbortSignal | undefined): { response: unknown; release: () => void } {
  let release!: () => void
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      const aborted = new Promise<never>((_resolve, reject) => {
        if (!signal) return
        if (signal.aborted) reject(signal.reason ?? new Error('aborted'))
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
      })
      try {
        await Promise.race([opened, aborted])
        controller.close()
      } catch (error) {
        controller.error(error)
      }
    }
  })
  return {
    response: {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(text.length) }),
      body
    },
    release
  }
}

describe('high-tier ASR download lifecycle', () => {
  let root: string
  let release: (() => void) | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-asr-lifecycle-'))
    electron.profile.path = root
    release = undefined
    electron.net.fetch.mockReset()
    electron.net.fetch.mockImplementation((_url: string, init?: { signal?: AbortSignal }) => {
      const h = held('abc', init?.signal)
      release = h.release
      return Promise.resolve(h.response)
    })
  })

  afterEach(() => {
    release?.()
    rmSync(root, { recursive: true, force: true })
  })

  it('Remove aborts the transfer and a late finish does not recreate the model', async () => {
    const run = ensureHighTierAsrModel(SPEC)
    await vi.waitFor(() => expect(electron.net.fetch).toHaveBeenCalled())
    await removeHighTierAsrModel(SPEC)
    release?.()
    await run
    expect(existsSync(asrModelDir(SPEC))).toBe(false)
    expect(asrModelDownloadState().status).not.toBe('downloading')
    expect(asrModelDownloadState().status).toBe('idle')
  })
})
