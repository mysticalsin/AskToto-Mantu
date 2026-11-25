import { randomBytes } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSafeEntryName } from './archive'
import {
  DISK_HEADROOM_BYTES,
  createSpeechPackEngine,
  type ActivationStep,
  type SpeechPackEngineOptions,
  type SpeechPackState
} from './engine'
import type { SpeechPackComponent, SpeechPackComponentId } from './manifest'
import { rangeHandler, serve, sha256Hex, type FixtureServer } from './test-helpers/test-server.fixture'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'

const WHISPER: SpeechPackComponentId = 'asr.whisper-base-q8'
const PARAKEET: SpeechPackComponentId = 'asr.parakeet-tdt-0.6b-v3-int8'

const contents: Record<string, Buffer> = {
  'a.bin': randomBytes(30_000),
  'sub/b.bin': randomBytes(50_000),
  'p.bin': randomBytes(20_000)
}
const wav = randomBytes(4_000)
const fixture = { bytes: wav.length, sha256: sha256Hex(wav) }

const fileOf = (path: string) => ({ path, bytes: contents[path].length, sha256: sha256Hex(contents[path]) })
const total = (c: SpeechPackComponent): number => c.files.reduce((n, f) => n + f.bytes, 0)

let dir: string
let root: string
let server: FixtureServer | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speech-pack-engine-'))
  root = join(dir, 'packs')
  writeFileSync(join(dir, 'en.wav'), wav)
})
afterEach(async () => {
  await server?.close()
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})

const serveFiles = (extra?: Parameters<typeof rangeHandler>[1]): Promise<FixtureServer> =>
  serve((req, res, i) => {
    const key = decodeURIComponent((req.url ?? '').replace(/^\/pin\//, ''))
    const body = contents[key]
    if (!body) {
      res.statusCode = 404
      res.end()
      return
    }
    rangeHandler(body, extra)(req, res, i)
  })

const whisper = (base: string): SpeechPackComponent => ({
  id: WHISPER,
  version: '1',
  files: [fileOf('a.bin'), fileOf('sub/b.bin')],
  source: { kind: 'files', baseUrl: `${base}/pin` }
})
const parakeetFiles = (base: string): SpeechPackComponent => ({
  id: PARAKEET,
  version: '1',
  files: [fileOf('p.bin')],
  source: { kind: 'files', baseUrl: `${base}/pin` }
})

const make = (components: SpeechPackComponent[], over: Partial<SpeechPackEngineOptions> = {}) =>
  createSpeechPackEngine({
    rootDir: root,
    fixtureWavPath: join(dir, 'en.wav'),
    fixture,
    selfTest: async () => 'hello world',
    components,
    sleep: async () => undefined,
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    emitIntervalMs: 0,
    ...over
  })

const packMatches = (c: SpeechPackComponent, at: string): boolean =>
  c.files.every((f) => existsSync(join(at, f.path)) && sha256Hex(readFileSync(join(at, f.path))) === f.sha256)
const marker = (id: SpeechPackComponentId): string => join(root, id, 'active.json')

describe('speech-pack engine', () => {
  it('downloads, verifies, self-tests and activates a pack', async () => {
    server = await serveFiles()
    const c = whisper(server.base)
    const selfTest = vi.fn(async ({ packDir, wavPath }: { packDir: string; wavPath: string }) => {
      expect(packMatches(c, packDir)).toBe(true)
      expect(readFileSync(wavPath).equals(wav)).toBe(true)
      return 'hello'
    })
    const engine = make([c], { selfTest })
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
    expect(selfTest).toHaveBeenCalledTimes(1)
    expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
    expect(JSON.parse(readFileSync(marker(WHISPER), 'utf8'))).toEqual({
      schema: 2,
      component: WHISPER,
      version: '1',
      manifestIdentity: componentManifestIdentity(c)
    })
    expect(existsSync(join(root, '.staging', WHISPER, '1'))).toBe(false)
  })

  it('keeps the rollback transaction alive when a ready listener synchronously cancels', async () => {
    server = await serveFiles()
    const c = whisper(server.base)
    const engine = make([c])
    engine.subscribe(({ id, state }) => {
      if (id === WHISPER && state.status === 'ready') engine.cancel(id)
    })
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
    expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
    expect(existsSync(marker(WHISPER))).toBe(false)
  })

  it('refuses on a disk shortfall with the required and free bytes, and writes nothing', async () => {
    server = await serveFiles()
    const c = whisper(server.base)
    const engine = make([c], { freeBytes: () => 1_000 })
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({
      status: 'error',
      kind: 'disk',
      requiredBytes: total(c) + DISK_HEADROOM_BYTES,
      freeBytes: 1_000
    })
    expect(server.requests).toHaveLength(0)
    expect(existsSync(root)).toBe(false)
  })

  it('rejects a linked model root before fetching or changing files outside the owned root', async () => {
    server = await serveFiles()
    const c = whisper(server.base)
    const outside = join(dir, 'outside')
    mkdirSync(outside)
    const sentinel = join(outside, 'sentinel.bin')
    writeFileSync(sentinel, 'keep outside data')
    symlinkSync(outside, root, process.platform === 'win32' ? 'junction' : 'dir')
    const engine = make([c])
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'tamper' })
    expect(server.requests).toHaveLength(0)
    expect(readFileSync(sentinel, 'utf8')).toBe('keep outside data')
  })

  it('needs exactly the remaining bytes plus 512 MB of headroom', async () => {
    server = await serveFiles()
    const c = whisper(server.base)
    const need = total(c) + DISK_HEADROOM_BYTES
    const short = make([c], { freeBytes: () => need - 1 })
    short.enqueue([WHISPER])
    await short.whenIdle()
    expect(short.getState(WHISPER).status).toBe('error')
    const enough = make([c], { freeBytes: () => need })
    enough.enqueue([WHISPER])
    await enough.whenIdle()
    expect(enough.getState(WHISPER)).toEqual({ status: 'ready' })
  })

  it('does not fetch a pack whose upstream pin has not been recorded', async () => {
    const c: SpeechPackComponent = { ...whisper('http://127.0.0.1:1'), source: { kind: 'files', baseUrl: null } }
    const engine = make([c])
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'http' })
    expect(existsSync(root)).toBe(false)
  })

  it('reports captive when the host answers with a login page, and offline when unreachable', async () => {
    server = await serve((_req, res) => {
      res.setHeader('content-type', 'text/html')
      res.end('<html>login</html>')
    })
    const captive = make([whisper(server.base)])
    captive.enqueue([WHISPER])
    await captive.whenIdle()
    expect(captive.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'captive' })

    const unreachable = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const offline = make([whisper('http://127.0.0.1:1')], { fetch: unreachable, timing: { maxAttempts: 2 } })
    offline.enqueue([WHISPER])
    await offline.whenIdle()
    expect(offline.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'offline' })
  })

  it('reports tamper for a pack whose bytes differ from the pin', async () => {
    const flipped = Buffer.from(contents['a.bin'])
    flipped[10] ^= 0xff
    server = await serve((req, res, i) => {
      const key = (req.url ?? '').replace(/^\/pin\//, '')
      rangeHandler(key === 'a.bin' ? flipped : contents[key])(req, res, i)
    })
    const engine = make([whisper(server.base)])
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'tamper' })
    expect(existsSync(marker(WHISPER))).toBe(false)
    expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
  })

  it('does not activate when the self-test decodes nothing', async () => {
    server = await serveFiles()
    const engine = make([whisper(server.base)], { selfTest: async () => '   ' })
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({ status: 'error' })
    expect(existsSync(marker(WHISPER))).toBe(false)
    expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
  })

  it('does not activate when the self-test fixture is not the pinned one', async () => {
    server = await serveFiles()
    writeFileSync(join(dir, 'en.wav'), randomBytes(4_000))
    const selfTest = vi.fn(async () => 'text')
    const engine = make([whisper(server.base)], { selfTest })
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'tamper' })
    expect(selfTest).not.toHaveBeenCalled()
  })

  it('queues the selected engine first and runs one download at a time', async () => {
    server = await serveFiles()
    const engine = make([whisper(server.base), parakeetFiles(server.base)])
    engine.enqueue([WHISPER, PARAKEET], PARAKEET)
    expect(engine.getState(PARAKEET).status).toBe('downloading')
    expect(engine.getState(WHISPER).status).toBe('queued')
    await engine.whenIdle()
    const urls = server.requests.map((r) => r.url)
    expect(urls[0]).toBe('/pin/p.bin')
    expect(urls.slice(1)).toEqual(['/pin/a.bin', '/pin/sub/b.bin'])
    expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
    expect(engine.getState(PARAKEET)).toEqual({ status: 'ready' })
  })

  it('ignores a second enqueue for a pack that is already downloading', async () => {
    server = await serveFiles()
    const engine = make([whisper(server.base)])
    engine.enqueue([WHISPER])
    engine.enqueue([WHISPER])
    await engine.whenIdle()
    expect(server.requests).toHaveLength(2)
  })

  describe('cancel and pause', () => {
    const hanging = (): Promise<FixtureServer> =>
      serve((_req, res) => {
        res.setHeader('etag', '"v1"')
        res.setHeader('content-length', String(contents['a.bin'].length))
        res.write(contents['a.bin'].subarray(0, 5_000))
      })

    it('cancel stops the transfer, removes what was staged and reports cancelled', async () => {
      server = await hanging()
      const engine = make([whisper(server.base)])
      engine.enqueue([WHISPER])
      await vi.waitFor(() => expect(server?.requests.length).toBe(1))
      engine.cancel(WHISPER)
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
      expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
    })

    it('a cancel after a pause on a running transfer still removes staging and ends cancelled [SEC-2]', async () => {
      server = await hanging()
      const engine = make([whisper(server.base)])
      engine.enqueue([WHISPER])
      await vi.waitFor(() => expect(server?.requests.length).toBe(1))
      await vi.waitFor(() => expect(existsSync(join(root, '.staging', WHISPER))).toBe(true))
      engine.pause(WHISPER)
      engine.cancel(WHISPER)
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
      expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
    })

    it('the policy-block sequence (pause, cancel, a failed early rm) ends with staging removed once idle [SEC-2]', async () => {
      server = await hanging()
      const engine = make([whisper(server.base)])
      engine.enqueue([WHISPER])
      await vi.waitFor(() => expect(existsSync(join(root, '.staging', WHISPER))).toBe(true))
      engine.pause(WHISPER) // service.policyChanged()
      engine.cancel(WHISPER) // discardPartial -> service.action('cancel')
      // discardPartial's own rm may fail on Windows while the handle is open; only the engine's rm is relied on.
      await engine.whenIdle()
      expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
      expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
    })

    it('cancel also works on a queued pack', async () => {
      server = await hanging()
      const engine = make([whisper(server.base), parakeetFiles(server.base)])
      engine.enqueue([WHISPER, PARAKEET], WHISPER)
      engine.cancel(PARAKEET)
      expect(engine.getState(PARAKEET)).toEqual({ status: 'error', kind: 'cancelled' })
      engine.cancel(WHISPER)
      await engine.whenIdle()
    })

    /**
     * A synthetic origin that sends a strong-ETag prefix of a.bin and then holds the connection open, with the
     * openFile seam reporting exactly when the partial file is open and when its bytes are persisted.
     */
    const heldPrefix = async (prefixBytes: number) => {
      let healthy = false
      const ok = rangeHandler(contents['a.bin'])
      server = await serve((req, res, i) => {
        if (healthy) {
          ok(req, res, i)
          return
        }
        res.setHeader('etag', '"v1"')
        res.setHeader('content-length', String(contents['a.bin'].length))
        res.write(contents['a.bin'].subarray(0, prefixBytes))
      })
      const partial = join(root, '.staging', WHISPER, '1', 'a.bin.partial')
      let opened!: () => void
      let persisted!: () => void
      const whenOpened = new Promise<void>((resolve) => (opened = resolve))
      const whenPersisted = new Promise<void>((resolve) => (persisted = resolve))
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      return {
        partial,
        whenOpened,
        whenPersisted,
        release,
        serveHealthy: () => (healthy = true),
        /** gateOpen holds the downloader after the (still empty) partial exists and before any byte is written. */
        openFile: (gateOpen: boolean) =>
          (async (path, flags) => {
            const handle = await open(path, flags)
            const actualWrite = handle.write.bind(handle) as (...args: unknown[]) => Promise<{ bytesWritten: number }>
            let written = 0
            handle.write = (async (...args: unknown[]) => {
              const result = await actualWrite(...args)
              written += result.bytesWritten
              if (written >= prefixBytes) persisted()
              return result
            }) as typeof handle.write
            opened()
            if (gateOpen) await gate
            return handle
          }) as typeof open
      }
    }

    it('pause keeps the partial file and a later enqueue resumes with Range', async () => {
      const held = await heldPrefix(5_000)
      const c = whisper(server!.base)
      const engine = make([{ ...c, files: [c.files[0]] }], { openFile: held.openFile(false) })
      engine.enqueue([WHISPER])
      // Wait for the 5000 persisted bytes, not for the file to exist: the file is opened before the first chunk.
      await held.whenPersisted
      engine.pause(WHISPER)
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'paused' })
      const prefix = contents['a.bin'].subarray(0, 5_000)
      expect(readFileSync(held.partial).length).toBe(5_000)
      expect(readFileSync(held.partial).equals(prefix)).toBe(true)
      expect(JSON.parse(readFileSync(`${held.partial}.json`, 'utf8')).validator).toBe('"v1"')

      held.serveHealthy()
      engine.enqueue([WHISPER])
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(server!.requests).toHaveLength(2)
      expect(server!.requests[1].headers.range).toBe('bytes=5000-')
      expect(server!.requests[1].headers['if-range']).toBe('"v1"')
      expect(readFileSync(join(root, WHISPER, '1', 'a.bin')).equals(contents['a.bin'])).toBe(true)
    })

    it('a pause before any byte is written leaves an empty partial and the resume sends no Range', async () => {
      const held = await heldPrefix(5_000)
      const c = whisper(server!.base)
      const engine = make([{ ...c, files: [c.files[0]] }], { openFile: held.openFile(true) })
      try {
        engine.enqueue([WHISPER])
        // The partial exists and is empty while the downloader is held before its first read/write.
        await held.whenOpened
        expect(existsSync(held.partial)).toBe(true)
        expect(readFileSync(held.partial).length).toBe(0)
        engine.pause(WHISPER)
      } finally {
        held.release()
      }
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'paused' })
      expect(readFileSync(held.partial).length).toBe(0)

      held.serveHealthy()
      engine.enqueue([WHISPER])
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(server!.requests).toHaveLength(2)
      expect(server!.requests[1].headers.range).toBeUndefined()
      expect(server!.requests[1].headers['if-range']).toBeUndefined()
      expect(readFileSync(join(root, WHISPER, '1', 'a.bin')).equals(contents['a.bin'])).toBe(true)
    })

    describe('cancel wins over activation', () => {
      const cancelled = async (opts: (cancel: () => void) => Partial<SpeechPackEngineOptions>) => {
        server = await serveFiles()
        const c = whisper(server.base)
        const selfTest = vi.fn(async () => 'hello')
        const engine: ReturnType<typeof make> = make([c], {
          selfTest,
          ...opts(() => engine.cancel(WHISPER))
        })
        engine.enqueue([WHISPER])
        await engine.whenIdle()
        expect(engine.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
        expect(existsSync(marker(WHISPER))).toBe(false)
        expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
        expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
        return selfTest
      }

      it('a cancel during verifying never reaches the self-test', async () => {
        const selfTest = await cancelled((cancel) => ({
          onActivationStep: (step) => {
            if (step === 'staged-verified') cancel()
          }
        }))
        expect(selfTest).not.toHaveBeenCalled()
      })

      it('a cancel during the self-test never activates the pack', async () => {
        await cancelled((cancel) => ({
          selfTest: async () => {
            cancel()
            return 'hello'
          }
        }))
      })

      it('a cancel after the self-test never renames the pack into place', async () => {
        await cancelled((cancel) => ({
          onActivationStep: (step) => {
            if (step === 'self-tested') cancel()
          }
        }))
      })

      it('restores the previous complete pack when cancelled after the replacement marker is written', async () => {
        server = await serveFiles()
        const c = whisper(server.base)
        const first = make([c])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const priorMarker = readFileSync(marker(WHISPER))
        const priorBytes = c.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))

        let replacing!: ReturnType<typeof make>
        replacing = make([c], {
          onActivationStep: (step) => {
            if (step === 'marker-written') replacing.cancel(WHISPER)
          }
        })
        replacing.repair(WHISPER)
        await replacing.whenIdle()

        expect(replacing.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
        expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
        expect(readFileSync(marker(WHISPER))).toEqual(priorMarker)
        expect(c.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))).toEqual(priorBytes)
      })

      it.each([
        ['cancel', 'old-moved-aside'],
        ['policy', 'old-moved-aside'],
        ['cancel', 'renamed'],
        ['policy', 'renamed']
      ] as const)('restores the existing ready pack after a same-version repair %s at %s', async (mode, step) => {
        server = await serveFiles()
        const c = whisper(server.base)
        const initial = make([c])
        initial.enqueue([WHISPER])
        await initial.whenIdle()
        const priorMarker = readFileSync(marker(WHISPER))
        let allowed = true
        let replacing!: ReturnType<typeof make>
        replacing = make([c], {
          authorizeTransfer: () => allowed,
          onActivationStep: (at) => {
            if (at !== step) return
            if (mode === 'cancel') replacing.cancel(WHISPER)
            else allowed = false
          }
        })
        replacing.repair(WHISPER)
        await replacing.whenIdle()

        expect(replacing.getState(WHISPER).status).toBe('error')
        expect(readFileSync(marker(WHISPER))).toEqual(priorMarker)
        expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
      })

      it('keeps the previous directory available for cancellation after the marker check', async () => {
        server = await serveFiles()
        const c = whisper(server.base)
        const first = make([c])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const priorMarker = readFileSync(marker(WHISPER))
        const priorBytes = c.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))

        let entered = false
        let releaseGate!: () => void
        const gate = new Promise<void>((resolve) => {
          releaseGate = resolve
        })
        let replacing!: ReturnType<typeof make>
        replacing = make([c], {
          onActivationStep: async (step) => {
            if ((step as string) === 'ready-check') {
              entered = true
              await gate
            }
          }
        })
        replacing.repair(WHISPER)
        try {
          await vi.waitFor(() => expect(entered).toBe(true))
          replacing.cancel(WHISPER)
        } finally {
          releaseGate()
        }
        await replacing.whenIdle()
        expect(replacing.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
        expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
        expect(readFileSync(marker(WHISPER))).toEqual(priorMarker)
        expect(c.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))).toEqual(priorBytes)
        expect(readdirSync(join(root, WHISPER)).some((name) => name.includes('.old-'))).toBe(false)
      })

      it.each([
        'marker-written',
        'ready-check'
      ] as const)('never restores unmarked bytes as active when cancelled at %s', async (step) => {
        server = await serveFiles()
        const c = whisper(server.base)
        const first = make([c])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const priorBytes = c.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))
        rmSync(marker(WHISPER))

        let originalAside: string | undefined
        let replacing!: ReturnType<typeof make>
        replacing = make([c], {
          onActivationStep: (at) => {
            if (at === 'old-moved-aside') {
              const asides = readdirSync(join(root, WHISPER)).filter((name) => name.includes('.old-'))
              expect(asides).toHaveLength(1)
              originalAside = join(root, WHISPER, asides[0])
            }
            if (at === step) replacing.cancel(WHISPER)
          }
        })
        replacing.enqueue([WHISPER])
        await replacing.whenIdle()

        expect(replacing.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
        expect(originalAside).toBeDefined()
        expect(packMatches(c, originalAside!)).toBe(true)
        expect(c.files.map((file) => readFileSync(join(originalAside!, file.path)))).toEqual(priorBytes)
        expect(existsSync(marker(WHISPER))).toBe(false)
        expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
        const next = make([c])
        await next.initialise()
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(existsSync(marker(WHISPER))).toBe(false)
        expect(existsSync(join(root, WHISPER, '1'))).toBe(false)
        expect(packMatches(c, originalAside!)).toBe(true)
      })
    })
  })

  describe('activation kill points', () => {
    const STEPS: ActivationStep[] = [
      'staged-verified',
      'self-tested',
      'renamed',
      'marker-tmp-written',
      'marker-written'
    ]
    const asideDirs = (): string[] => readdirSync(join(root, WHISPER)).filter((name) => name.includes('.old-'))

    it.each([
      ...STEPS,
      'old-moved-aside' as const
    ])('killed after %s while replacing an existing pack: no marker over a missing or partial pack, and the next start recovers', async (step) => {
      server = await serveFiles()
      const c = whisper(server.base)
      const first = make([c])
      first.enqueue([WHISPER])
      await first.whenIdle()
      // An unmarked pack directory forces the next install to replace it.
      rmSync(marker(WHISPER))

      const killed = make([c], {
        onActivationStep: (at) => {
          if (at === step) throw new Error('killed')
        }
      })
      killed.enqueue([WHISPER])
      await killed.whenIdle()

      const active = join(root, WHISPER, '1')
      if (existsSync(marker(WHISPER))) expect(packMatches(c, active)).toBe(true)
      if (existsSync(active)) expect(packMatches(c, active)).toBe(true)
      if (step === 'old-moved-aside') {
        expect(existsSync(active)).toBe(false)
        expect(asideDirs()).toHaveLength(1)
      }
      if (step !== 'marker-written') expect(existsSync(marker(WHISPER))).toBe(false)

      const before = server.requests.length
      const next = make([c])
      await next.initialise()
      if (step === 'old-moved-aside') {
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(packMatches(c, active)).toBe(false)
        expect(asideDirs()).toHaveLength(1)
      } else if (step === 'marker-written') {
        expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
        expect(packMatches(c, active)).toBe(true)
      } else {
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
      }
      // A complete but unmarked set is reusable only after this explicit install request re-verifies
      // and self-tests it; startup never creates an activation receipt on the user's behalf.
      const retainedBeforeInstall = asideDirs()
      next.enqueue([WHISPER])
      await next.whenIdle()
      expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(packMatches(c, active)).toBe(true)
      expect(existsSync(marker(WHISPER))).toBe(true)
      const retainedAfterInstall = asideDirs()
      if (step === 'marker-written') expect(retainedAfterInstall).toEqual([])
      else expect(retainedAfterInstall.length).toBeGreaterThan(0)
      expect(retainedAfterInstall).toEqual(expect.arrayContaining(retainedBeforeInstall))
      for (const aside of retainedAfterInstall) expect(packMatches(c, join(root, WHISPER, aside))).toBe(true)
      const activatedMarker = readFileSync(marker(WHISPER))
      // Only a later startup with a verified active pack and receipt may discard rollback bytes.
      const later = make([c])
      await later.initialise()
      expect(later.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(readFileSync(marker(WHISPER))).toEqual(activatedMarker)
      expect(packMatches(c, active)).toBe(true)
      expect(asideDirs()).toEqual([])
      expect(server.requests.length).toBe(before)
    })

    it.each(
      STEPS
    )('killed after %s: no marker without a whole pack, no half-filled pack, and the next start recovers without refetching', async (step) => {
      server = await serveFiles()
      const c = whisper(server.base)
      const killed = make([c], {
        onActivationStep: (at) => {
          if (at === step) throw new Error('killed')
        }
      })
      killed.enqueue([WHISPER])
      await killed.whenIdle()

      const active = join(root, WHISPER, '1')
      if (existsSync(marker(WHISPER))) expect(packMatches(c, active)).toBe(true)
      if (existsSync(active)) expect(packMatches(c, active)).toBe(true)
      if (step === 'staged-verified' || step === 'self-tested') {
        expect(existsSync(marker(WHISPER))).toBe(false)
        expect(existsSync(active)).toBe(false)
      }
      if (step !== 'marker-written') expect(existsSync(marker(WHISPER))).toBe(false)

      // Startup observes the disk without activating an unmarked pack; the explicit request below
      // verifies and self-tests retained complete bytes without refetching them.
      const before = server.requests.length
      const next = make([c])
      await next.initialise()
      if (step === 'marker-written') {
        expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
      } else {
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
      }
      next.enqueue([WHISPER])
      await next.whenIdle()
      expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(packMatches(c, active)).toBe(true)
      expect(JSON.parse(readFileSync(marker(WHISPER), 'utf8')).component).toBe(WHISPER)
      // Verified files are never fetched again.
      expect(server.requests.length).toBe(before)
    })

    it('rechecks fresh authority immediately before activation and preserves the previous marker', async () => {
      server = await serveFiles()
      const previous = whisper(server.base)
      const first = make([previous])
      first.enqueue([WHISPER])
      await first.whenIdle()
      const previousMarker = readFileSync(marker(WHISPER))
      const nextComponent = { ...previous, version: '2' }
      let activationRevoked = false
      const replacing = make([nextComponent], {
        authorizeActivation: async () => !activationRevoked,
        onActivationStep: (step) => {
          if (step === 'self-tested') activationRevoked = true
        }
      })
      replacing.enqueue([WHISPER])
      await replacing.whenIdle()
      expect(replacing.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'policy' })
      expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
      expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
    })

    it('keeps the prior marker and exact same-version backup when owned rollback is denied', async () => {
      server = await serveFiles()
      const previous = whisper(server.base)
      const first = make([previous])
      first.enqueue([WHISPER])
      await first.whenIdle()
      const previousMarker = readFileSync(marker(WHISPER))
      let activationRevoked = false
      const replacing = make([previous], {
        authorizeActivation: async () => !activationRevoked,
        authorizeRollback: async () => false,
        onActivationStep: (step) => {
          if (step === 'renamed') activationRevoked = true
        }
      })
      replacing.repair(WHISPER)
      await replacing.whenIdle()
      expect(replacing.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'policy' })
      expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
      expect(activationRevoked).toBe(true)
      expect(asideDirs()).toHaveLength(1)
      expect(packMatches(previous, join(root, WHISPER, asideDirs()[0]))).toBe(true)
    })

    it('preserves the prior version directory and marker when a newer activation is revoked', async () => {
      server = await serveFiles()
      const previous = whisper(server.base)
      const first = make([previous])
      first.enqueue([WHISPER])
      await first.whenIdle()
      const previousMarker = readFileSync(marker(WHISPER))
      let activationRevoked = false
      const newer = make([{ ...previous, version: '2' }], {
        authorizeActivation: async () => !activationRevoked,
        onActivationStep: (step) => {
          if (step === 'renamed') activationRevoked = true
        }
      })
      newer.enqueue([WHISPER])
      await newer.whenIdle()
      expect(newer.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'policy' })
      expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
      expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
      expect(existsSync(join(root, WHISPER, '2'))).toBe(false)
    })

    describe('component version transitions', () => {
      it('preserves a valid prior-version marker without declaring that version ready', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))

        const nextVersion = { ...previous, version: '2' }
        const next = make([nextVersion])
        await next.initialise()
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(existsSync(join(root, WHISPER, '2'))).toBe(false)
      })

      it('does not preserve a prior marker with an unsafe version path', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        writeFileSync(
          marker(WHISPER),
          JSON.stringify({
            schema: 2,
            component: WHISPER,
            version: '../en.wav',
            manifestIdentity: componentManifestIdentity(previous)
          })
        )
        const outsideBefore = readFileSync(join(dir, 'en.wav'))

        const next = make([{ ...previous, version: '2' }])
        await next.initialise()
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(existsSync(marker(WHISPER))).toBe(false)
        expect(readFileSync(join(dir, 'en.wav'))).toEqual(outsideBefore)
      })

      it('preserves an unrecognized marker shape instead of treating its missing version as an unsafe path', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const unknownMarker = Buffer.from(
          JSON.stringify({
            schema: 2,
            component: WHISPER,
            manifestIdentity: componentManifestIdentity(previous),
            extra: 1
          })
        )
        writeFileSync(marker(WHISPER), unknownMarker)

        const next = make([{ ...previous, version: '2' }])
        await next.initialise()
        expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(readFileSync(marker(WHISPER))).toEqual(unknownMarker)
      })

      it('preserves the prior-version marker and directory when preflight refuses an update', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))

        const nextVersion = { ...previous, version: '2' }
        const next = make([nextVersion], { freeBytes: () => 0 })
        next.enqueue([WHISPER])
        await next.whenIdle()
        expect(next.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'disk' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(server.requests).toHaveLength(previous.files.length)
      })

      it('restores the prior-version marker and directory when cancellation lands after activation', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))

        const nextVersion = { ...previous, version: '2' }
        let next!: ReturnType<typeof make>
        next = make([nextVersion], {
          onActivationStep: (step) => {
            if (step === 'marker-written') next.cancel(WHISPER)
          }
        })
        next.enqueue([WHISPER])
        await next.whenIdle()
        expect(next.getState(WHISPER)).toEqual({ status: 'error', kind: 'cancelled' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(existsSync(join(root, WHISPER, '2'))).toBe(false)
      })

      it('keeps the prior marker through a kill before the new marker switch', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))

        const nextVersion = { ...previous, version: '2' }
        const killed = make([nextVersion], {
          onActivationStep: (step) => {
            if (step === 'marker-tmp-written') throw new Error('killed')
          }
        })
        killed.enqueue([WHISPER])
        await killed.whenIdle()
        expect(killed.getState(WHISPER)).toMatchObject({ status: 'error', kind: 'http' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(packMatches(nextVersion, join(root, WHISPER, '2'))).toBe(true)

        const before = server.requests.length
        const selfTest = vi.fn(async ({ packDir }: { packDir: string }) => {
          expect(packDir).toBe(join(root, '.staging', WHISPER, '2'))
          expect(packMatches(nextVersion, packDir)).toBe(true)
          expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
          return 'hello world'
        })
        const recovered = make([nextVersion], { selfTest })
        await recovered.initialise()
        expect(recovered.getState(WHISPER)).toEqual({ status: 'not-installed' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(nextVersion, join(root, WHISPER, '2'))).toBe(true)
        expect(selfTest).not.toHaveBeenCalled()
        recovered.enqueue([WHISPER])
        await recovered.whenIdle()
        expect(recovered.getState(WHISPER)).toEqual({ status: 'ready' })
        expect(selfTest).toHaveBeenCalledTimes(1)
        expect(JSON.parse(readFileSync(marker(WHISPER), 'utf8')).version).toBe('2')
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(packMatches(nextVersion, join(root, WHISPER, '2'))).toBe(true)
        expect(server.requests.length).toBe(before)
      })

      it('refuses a tampered update and leaves the prior verified version active and byte-identical', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))
        const priorBytes = previous.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))
        await server.close()

        const flipped = Buffer.from(contents['sub/b.bin'])
        flipped[7] ^= 0xff
        server = await serve((req, res, i) => {
          const key = decodeURIComponent((req.url ?? '').replace(/^\/pin\//, ''))
          rangeHandler(key === 'sub/b.bin' ? flipped : contents[key])(req, res, i)
        })
        const nextVersion = { ...whisper(server.base), version: '2' }
        const selfTest = vi.fn(async () => 'hello world')
        const next = make([nextVersion], { selfTest })
        next.enqueue([WHISPER])
        await next.whenIdle()
        expect(next.getState(WHISPER)).toMatchObject({
          status: 'error',
          kind: 'tamper'
        })
        expect(selfTest).not.toHaveBeenCalled()
        expect(existsSync(join(root, WHISPER, '2'))).toBe(false)
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(previous.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))).toEqual(priorBytes)

        // The tampered attempt does not disturb the previous manifest's activation after a restart.
        const restarted = make([previous])
        await restarted.initialise()
        expect(restarted.getState(WHISPER)).toEqual({ status: 'ready' })
      })

      it('keeps the prior version active when the disk fills mid-update, and only an explicit retry resumes', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))
        const nextVersion = { ...previous, version: '2' }
        const before = server.requests.length

        let diskFull = true
        let writes = 0
        const openFile = (async (path, flags) => {
          const handle = await open(path, flags)
          const actualWrite = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>
          handle.write = (async (...args: unknown[]) => {
            if (diskFull && ++writes > 1)
              throw Object.assign(new Error('no space left on device'), {
                code: 'ENOSPC'
              })
            return actualWrite(...args)
          }) as typeof handle.write
          return handle
        }) as typeof open
        const selfTest = vi.fn(async () => 'hello world')
        const next = make([nextVersion], { openFile, selfTest })
        next.enqueue([WHISPER])
        await next.whenIdle()
        expect(next.getState(WHISPER)).toMatchObject({
          status: 'error',
          kind: 'disk'
        })
        expect(selfTest).not.toHaveBeenCalled()
        expect(existsSync(join(root, WHISPER, '2'))).toBe(false)
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        // A full disk is terminal for this attempt: no automatic retry hammered the server.
        expect(server.requests.length - before).toBeLessThanOrEqual(nextVersion.files.length)

        const restarted = make([previous])
        await restarted.initialise()
        expect(restarted.getState(WHISPER)).toEqual({ status: 'ready' })

        // Space is freed; only an explicit enqueue activates the update.
        diskFull = false
        const idleRequests = server.requests.length
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(server.requests.length).toBe(idleRequests)
        expect(next.getState(WHISPER)).toMatchObject({
          status: 'error',
          kind: 'disk'
        })
        next.enqueue([WHISPER])
        await next.whenIdle()
        expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
        expect(JSON.parse(readFileSync(marker(WHISPER), 'utf8')).version).toBe('2')
        expect(packMatches(nextVersion, join(root, WHISPER, '2'))).toBe(true)
      })

      it('restores the prior version when the replacement rename fails after the old pack was moved aside', async () => {
        server = await serveFiles()
        const previous = whisper(server.base)
        const first = make([previous])
        first.enqueue([WHISPER])
        await first.whenIdle()
        const previousMarker = readFileSync(marker(WHISPER))
        const priorBytes = previous.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))

        // Occupying the destination with a non-empty directory makes the staging-to-final rename fail.
        const replacing = make([previous], {
          onActivationStep: (step) => {
            if (step === 'old-moved-aside') {
              mkdirSync(join(root, WHISPER, '1'), { recursive: true })
              writeFileSync(join(root, WHISPER, '1', 'squatter.bin'), 'x')
            }
          }
        })
        replacing.repair(WHISPER)
        await replacing.whenIdle()
        expect(replacing.getState(WHISPER)).toMatchObject({ status: 'error' })
        expect(replacing.getState(WHISPER)).not.toEqual({ status: 'ready' })
        expect(readFileSync(marker(WHISPER))).toEqual(previousMarker)
        expect(packMatches(previous, join(root, WHISPER, '1'))).toBe(true)
        expect(existsSync(join(root, WHISPER, '1', 'squatter.bin'))).toBe(false)
        expect(previous.files.map((file) => readFileSync(join(root, WHISPER, '1', file.path)))).toEqual(priorBytes)
        expect(asideDirs()).toEqual([])

        const restarted = make([previous])
        await restarted.initialise()
        expect(restarted.getState(WHISPER)).toEqual({ status: 'ready' })
      })
    })

    it('keeps a corrupt active pack and marker available until an explicit verified repair swaps it', async () => {
      server = await serveFiles()
      const c = whisper(server.base)
      const first = make([c])
      first.enqueue([WHISPER])
      await first.whenIdle()
      writeFileSync(join(root, WHISPER, '1', 'a.bin'), randomBytes(30_000))

      const next = make([c])
      await next.initialise()
      expect(next.getState(WHISPER)).toEqual({ status: 'not-installed' })
      expect(existsSync(marker(WHISPER))).toBe(true)
      expect(existsSync(join(root, WHISPER, '1', 'a.bin'))).toBe(true)
      next.enqueue([WHISPER])
      await next.whenIdle()
      expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
    })

    it('refetches a same-size corrupt staged file instead of treating its length as verification', async () => {
      server = await serveFiles()
      const c = whisper(server.base)
      const stage = join(root, '.staging', WHISPER, '1')
      mkdirSync(stage, { recursive: true })
      const corrupt = Buffer.from(contents['a.bin'])
      corrupt[0] ^= 0xff
      writeFileSync(join(stage, 'a.bin'), corrupt)

      const engine = make([c])
      engine.enqueue([WHISPER])
      await engine.whenIdle()
      expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
      expect(server.requests.length).toBeGreaterThan(0)
    })

    it('does not trust a corrupt active marker when enqueue is called before initialise', async () => {
      server = await serveFiles()
      const c = whisper(server.base)
      const first = make([c])
      first.enqueue([WHISPER])
      await first.whenIdle()
      writeFileSync(join(root, WHISPER, '1', 'a.bin'), randomBytes(30_000))
      const before = server.requests.length

      const next = make([c])
      next.enqueue([WHISPER])
      await next.whenIdle()
      expect(next.getState(WHISPER)).toEqual({ status: 'ready' })
      expect(packMatches(c, join(root, WHISPER, '1'))).toBe(true)
      expect(existsSync(marker(WHISPER))).toBe(true)
      expect(server.requests.length).toBeGreaterThan(before)
    })
  })

  describe('events', () => {
    it('delivers at most one event per 250 ms per pack and ends on the latest state', async () => {
      server = await serveFiles()
      const engine = make([whisper(server.base)], { emitIntervalMs: 250 })
      const seen: Array<{ at: number; state: SpeechPackState }> = []
      engine.subscribe((e) => seen.push({ at: Date.now(), state: e.state }))
      engine.enqueue([WHISPER])
      await engine.whenIdle()
      await vi.waitFor(() => expect(seen.at(-1)?.state).toEqual({ status: 'ready' }), { timeout: 3_000 })
      for (let i = 1; i < seen.length; i++) expect(seen[i].at - seen[i - 1].at).toBeGreaterThanOrEqual(240)
    })

    it('carries only ids, counts and kinds — no path, URL or content', async () => {
      server = await serveFiles()
      const engine = make([whisper(server.base)])
      const seen: unknown[] = []
      engine.subscribe((e) => seen.push(e))
      engine.enqueue([WHISPER])
      await engine.whenIdle()
      const text = JSON.stringify([seen, engine.states()])
      expect(text).not.toContain(dir)
      expect(text).not.toContain('http')
      expect(text).not.toContain('hello')
    })
  })

  describe('archive sources', () => {
    const archiveBytes = randomBytes(10_000)
    const prefix = 'pack-dir'
    const archiveComponent = (base: string): SpeechPackComponent => ({
      id: PARAKEET,
      version: '1',
      files: [fileOf('p.bin')],
      source: {
        kind: 'archive',
        archive: { url: `${base}/pin/archive.bin`, bytes: archiveBytes.length, sha256: sha256Hex(archiveBytes) },
        entryPrefix: prefix,
        extractCapBytes: 100_000
      }
    })
    const serveArchive = (): Promise<FixtureServer> => serve((req, res, i) => rangeHandler(archiveBytes)(req, res, i))
    const one = (data: Buffer): Readable => Readable.from([data])
    const extractDir = join('.staging', PARAKEET, 'work', 'extract')

    it('extracts, checks each file against its own pin and activates', async () => {
      server = await serveArchive()
      const engine = make([archiveComponent(server.base)], {
        extractArchive: async (_archive, sink) => {
          await sink.addFile(`${prefix}/p.bin`, one(contents['p.bin']))
          await sink.addFile(`${prefix}/test_wavs/en.wav`, one(wav))
        }
      })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toEqual({ status: 'ready' })
      expect(readdirSync(join(root, PARAKEET, '1'))).toEqual(['p.bin'])
      expect(existsSync(join(root, '.staging', PARAKEET, 'work'))).toBe(false)
    })

    it('verifies an existing same-size archive before the extractor can consume it', async () => {
      server = await serveArchive()
      const archivePath = join(root, '.staging', PARAKEET, 'work', 'archive.download')
      mkdirSync(join(root, '.staging', PARAKEET, 'work'), { recursive: true })
      const corruptArchive = Buffer.from(archiveBytes)
      corruptArchive[0] ^= 0xff
      writeFileSync(archivePath, corruptArchive)
      let extractorSawPinnedArchive = false
      const component = archiveComponent(server.base)
      const engine = make([component], {
        extractArchive: async (path, sink) => {
          extractorSawPinnedArchive = readFileSync(path).equals(archiveBytes)
          await sink.addFile(`${prefix}/p.bin`, one(contents['p.bin']))
        }
      })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(extractorSawPinnedArchive).toBe(true)
      expect(engine.getState(PARAKEET)).toEqual({ status: 'ready' })
      expect(packMatches(component, join(root, PARAKEET, '1'))).toBe(true)
    })

    it('reports tamper when an extracted file does not match its pin', async () => {
      server = await serveArchive()
      const engine = make([archiveComponent(server.base)], {
        extractArchive: (_archive, sink) => sink.addFile(`${prefix}/p.bin`, one(randomBytes(20_000)))
      })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
      expect(existsSync(marker(PARAKEET))).toBe(false)
    })

    it('caps the extracted size', async () => {
      server = await serveArchive()
      const engine = make([archiveComponent(server.base)], {
        extractArchive: async (_archive, sink) => {
          await sink.addFile(`${prefix}/p.bin`, one(contents['p.bin']))
          await sink.addFile(`${prefix}/bomb.bin`, one(Buffer.alloc(200_000)))
        }
      })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
    })

    it('rejects an extracted link', async () => {
      server = await serveArchive()
      const engine = make([archiveComponent(server.base)], {
        extractArchive: async (_archive, sink) => {
          await sink.addFile(`${prefix}/p.bin`, one(contents['p.bin']))
          linkSync(join(root, extractDir, prefix, 'p.bin'), join(root, extractDir, prefix, 'alias.bin'))
        }
      })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
    })

    describe('a hostile archive', () => {
      const hostile = async (entries: Array<[string, Buffer]>, cap = 100_000) => {
        server = await serveArchive()
        const base = archiveComponent(server.base)
        const c: SpeechPackComponent =
          base.source.kind === 'archive' ? { ...base, source: { ...base.source, extractCapBytes: cap } } : base
        const engine = make([c], {
          extractArchive: async (_archive, sink) => {
            for (const [name, data] of entries) await sink.addFile(name, one(data))
          }
        })
        engine.enqueue([PARAKEET])
        await engine.whenIdle()
        return engine
      }
      const outside = (): string[] => readdirSync(dir).filter((name) => name !== 'packs' && name !== 'en.wav')

      it('refuses a ../ entry before writing anything', async () => {
        const engine = await hostile([['../../../evil.bin', Buffer.from('x')]])
        expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
        expect(outside()).toEqual([])
        expect(existsSync(join(root, 'evil.bin'))).toBe(false)
        expect(existsSync(marker(PARAKEET))).toBe(false)
      })

      it('refuses an absolute entry before writing anything', async () => {
        const target = join(dir, 'absolute.bin')
        const engine = await hostile([[target, Buffer.from('x')]])
        expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
        expect(existsSync(target)).toBe(false)
      })

      it('refuses a Windows drive or backslash entry', async () => {
        const engine = await hostile([['C:/evil.bin', Buffer.from('x')]])
        expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
        expect(outside()).toEqual([])
      })

      it('aborts an oversize entry as soon as the running total passes the cap', async () => {
        server = await serveArchive()
        const c = archiveComponent(server.base)
        let produced = 0
        const endless = async function* (): AsyncGenerator<Uint8Array> {
          for (let i = 0; i < 1_000; i++) {
            produced++
            yield Buffer.alloc(10_000)
          }
        }
        const engine = make([c], {
          extractArchive: (_archive, sink) => sink.addFile(`${prefix}/bomb.bin`, endless())
        })
        engine.enqueue([PARAKEET])
        await engine.whenIdle()
        expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'tamper' })
        expect(produced).toBeLessThanOrEqual(11)
        expect(outside()).toEqual([])
        expect(existsSync(marker(PARAKEET))).toBe(false)
      })
    })

    it('counts the archive and the extraction cap in the disk check', async () => {
      server = await serveArchive()
      const c = archiveComponent(server.base)
      const need = archiveBytes.length + 100_000 + DISK_HEADROOM_BYTES
      const engine = make([c], { freeBytes: () => need - 1, extractArchive: async () => undefined })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({
        status: 'error',
        kind: 'disk',
        requiredBytes: need,
        freeBytes: need - 1
      })
      expect(server.requests).toHaveLength(0)
    })

    it('does not credit a same-size corrupt archive in disk preflight', async () => {
      server = await serveArchive()
      const c = archiveComponent(server.base)
      const archivePath = join(root, '.staging', PARAKEET, 'work', 'archive.download')
      mkdirSync(join(root, '.staging', PARAKEET, 'work'), { recursive: true })
      const corruptArchive = Buffer.from(archiveBytes)
      corruptArchive[0] ^= 0xff
      writeFileSync(archivePath, corruptArchive)
      const need = archiveBytes.length + 100_000 + DISK_HEADROOM_BYTES
      const engine = make([c], { freeBytes: () => need - archiveBytes.length, extractArchive: async () => undefined })
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({
        status: 'error',
        kind: 'disk',
        requiredBytes: need,
        freeBytes: need - archiveBytes.length
      })
      expect(server.requests).toHaveLength(0)
      expect(readFileSync(archivePath)).toEqual(corruptArchive)
    })

    it('refuses an archive pack without a recorded archive pin', async () => {
      const c: SpeechPackComponent = {
        ...archiveComponent('http://127.0.0.1:1'),
        source: { kind: 'archive', archive: null, entryPrefix: prefix, extractCapBytes: 1 }
      }
      const engine = make([c])
      engine.enqueue([PARAKEET])
      await engine.whenIdle()
      expect(engine.getState(PARAKEET)).toMatchObject({ status: 'error', kind: 'http' })
    })
  })
})

describe('speech-pack engine evict (G87)', () => {
  it('evict removes only that component and the resolver reports not-installed', async () => {
    server = await serveFiles()
    const w = whisper(server.base)
    const p = parakeetFiles(server.base)
    const engine = make([w, p])
    engine.enqueue([WHISPER, PARAKEET])
    await engine.whenIdle()
    const sibling = join(dir, 'meetings', 'note.txt')
    mkdirSync(join(dir, 'meetings'), { recursive: true })
    writeFileSync(sibling, 'keep')
    const events: string[] = []
    engine.subscribe(({ id, state }) => events.push(`${id}:${state.status}`))

    const result = await engine.evict(WHISPER)

    expect(result.ok).toBe(true)
    // Measured from the files on disk: the pack files plus the marker, never less than the pinned weights.
    expect(result.ok && result.bytesFreed).toBeGreaterThanOrEqual(total(w))
    expect(existsSync(join(root, WHISPER))).toBe(false)
    expect(existsSync(join(root, '.staging', WHISPER))).toBe(false)
    expect((await resolveSpeechPack(root, w)).status).toBe('not-installed')
    expect(engine.getState(WHISPER)).toEqual({ status: 'not-installed' })
    expect(events).toContain(`${WHISPER}:not-installed`)
    expect(packMatches(p, join(root, PARAKEET, '1'))).toBe(true)
    expect((await resolveSpeechPack(root, p)).status).toBe('ready')
    expect(readFileSync(sibling, 'utf8')).toBe('keep')
  })

  it('evict reports absent when nothing is installed', async () => {
    server = await serveFiles()
    const engine = make([whisper(server.base)])
    expect(await engine.evict(WHISPER)).toEqual({ ok: false, reason: 'absent' })
  })

  it('evict refuses while the component is queued or downloading', async () => {
    server = await serveFiles()
    const w = whisper(server.base)
    const engine = make([w])
    engine.enqueue([WHISPER])
    expect(await engine.evict(WHISPER)).toEqual({ ok: false, reason: 'busy' })
    await engine.whenIdle()
    expect(engine.getState(WHISPER)).toEqual({ status: 'ready' })
    expect(packMatches(w, join(root, WHISPER, '1'))).toBe(true)
  })

  it('evict refuses a symlinked component directory instead of following it', async () => {
    server = await serveFiles()
    const w = whisper(server.base)
    const engine = make([w])
    const outside = join(dir, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'x.txt'), 'keep')
    mkdirSync(root, { recursive: true })
    symlinkSync(outside, join(root, WHISPER), 'dir')
    expect(await engine.evict(WHISPER)).toEqual({ ok: false, reason: 'failed' })
    expect(readFileSync(join(outside, 'x.txt'), 'utf8')).toBe('keep')
  })

  it('a crash after the rename leaves an evict-* entry that initialise sweeps', async () => {
    server = await serveFiles()
    const w = whisper(server.base)
    const leftover = join(root, '.staging', WHISPER, 'evict-0123')
    mkdirSync(leftover, { recursive: true })
    writeFileSync(join(leftover, 'a.bin'), contents['a.bin'])
    const engine = make([w])
    await engine.initialise()
    expect(existsSync(leftover)).toBe(false)
    expect(engine.getState(WHISPER)).toEqual({ status: 'not-installed' })
  })
})

describe('isSafeEntryName', () => {
  it.each([
    '../evil',
    'a/../../evil',
    '/abs/path',
    'C:/win',
    'C:\\win',
    'a\\b',
    '',
    'a\0b',
    'dir/file:stream',
    'CON.txt',
    'nul',
    'file.',
    'file ',
    'dir//file'
  ])('rejects %j', (name) => {
    expect(isSafeEntryName(name)).toBe(false)
  })
  it.each(['a.bin', 'dir/file.onnx', 'test_wavs/en.wav'])('accepts %j', (name) => {
    expect(isSafeEntryName(name)).toBe(true)
  })
})
