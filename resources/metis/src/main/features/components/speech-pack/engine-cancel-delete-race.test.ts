import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSpeechPackEngine } from './engine'
import type { SpeechPackComponent, SpeechPackComponentId } from './manifest'
import { serve, sha256Hex, type FixtureServer } from './test-helpers/test-server.fixture'

// Windows reports EPERM (delete-pending) when a recursive delete overlaps another delete of the same tree or a handle that
// is still closing; POSIX never does. The seam below injects exactly that error so the Windows-only failure is pinned on
// every platform: auto-backup.test.ts failed on windows-latest with `EPERM: operation not permitted, rmdir
// ...\.staging\<id>\1` as an unhandled rejection, which left the engine "downloading" and the backup without a timer.
const rmFaults = vi.hoisted(() => ({ remaining: 0, code: 'EPERM', calls: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: async (path: Parameters<typeof actual.rm>[0], options?: Parameters<typeof actual.rm>[1]) => {
      if (String(path).includes('.staging')) {
        rmFaults.calls += 1
        if (rmFaults.remaining > 0) {
          rmFaults.remaining -= 1
          throw Object.assign(new Error(`${rmFaults.code}: rmdir ${String(path)}`), { code: rmFaults.code })
        }
      }
      return actual.rm(path, options)
    }
  }
})

const WHISPER: SpeechPackComponentId = 'asr.whisper-base-q8'
const A = randomBytes(30_000)
const wav = randomBytes(4_000)
let dir: string
let server: FixtureServer | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speech-pack-cancel-race-'))
  writeFileSync(join(dir, 'en.wav'), wav)
  rmFaults.remaining = 0
  rmFaults.code = 'EPERM'
  rmFaults.calls = 0
})
afterEach(async () => {
  await server?.close()
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})

async function setup() {
  server = await serve((_req, res) => {
    res.setHeader('etag', '"v1"')
    res.setHeader('content-length', String(A.length))
    res.write(A.subarray(0, 5_000))
  })
  const component: SpeechPackComponent = {
    id: WHISPER,
    version: '1',
    files: [{ path: 'a.bin', bytes: A.length, sha256: sha256Hex(A) }],
    source: { kind: 'files', baseUrl: `${server.base}/pin` }
  }
  const root = join(dir, 'packs')
  const engine = createSpeechPackEngine({
    rootDir: root,
    fixtureWavPath: join(dir, 'en.wav'),
    fixture: { bytes: wav.length, sha256: sha256Hex(wav) },
    selfTest: async () => 'hello',
    components: [component],
    sleep: async () => undefined,
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    emitIntervalMs: 0
  })
  engine.enqueue([WHISPER])
  await vi.waitFor(() => expect(existsSync(join(root, '.staging', WHISPER))).toBe(true))
  return { engine, root }
}

describe('speech-pack engine cancel against a Windows delete-pending staging tree', () => {
  it('retries a transient EPERM, removes staging and settles as cancelled', async () => {
    const { engine, root } = await setup()
    rmFaults.remaining = 3
    engine.cancel(WHISPER)
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
    expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
    expect(rmFaults.calls).toBeGreaterThanOrEqual(4)
  })

  it('still settles as cancelled, without an unhandled rejection, when the delete never succeeds', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const { engine } = await setup()
      rmFaults.remaining = 1_000
      engine.cancel(WHISPER)
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      rmFaults.remaining = 0
    }
  })
})
