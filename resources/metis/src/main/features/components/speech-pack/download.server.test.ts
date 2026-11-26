import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakePackServer, type FakePackServer } from '../../../../test-helpers/fake-pack-server'
import { DEFAULT_TIMING, downloadVerified, type DownloadDeps } from './download'
import { createPacer } from './download-pacing'
import { SpeechPackError } from './errors'
import { sha256Hex } from './test-helpers/test-server.fixture'

// Real fetch against the in-process fake pack server (LS-2): resume, cross-launch scope, tamper, 5xx, offline, pacing.
const body = randomBytes(200_000)
const pin = { bytes: body.length, sha256: sha256Hex(body) }
const PATH = '/pin/model.bin'

let dir: string
let server: FakePackServer
let sleeps: number[]
let clock: number

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'speech-pack-fake-'))
  sleeps = []
  clock = 0
  server = await fakePackServer({ [PATH]: body })
})
afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const deps = (timing: Partial<typeof DEFAULT_TIMING> = {}, over: Partial<DownloadDeps> = {}): DownloadDeps => ({
  fetch: globalThis.fetch,
  sleep: async (ms) => {
    sleeps.push(ms)
    clock += ms
  },
  random: () => 0.5,
  now: () => clock,
  timing: { ...DEFAULT_TIMING, ...timing },
  ...over
})

// A cut transfer is dropped by the server only after the client has written every byte the server sent, so the
// resume offset is the cut itself and never depends on how fast this machine drains the stream.
const dropOnceWritten =
  (cut: number) =>
  (written: number): void => {
    if (written >= cut) server.releaseCut()
  }

const request = (over: Record<string, unknown> = {}) => ({
  url: server.url(PATH),
  dest: join(dir, 'model.bin'),
  ...pin,
  signal: new AbortController().signal,
  onProgress: () => undefined,
  ...over
})

const cutRequest = (cut: number, over: Record<string, unknown> = {}) => {
  server.cutAfter(cut)
  return request({ onProgress: dropOnceWritten(cut), ...over })
}

const failure = async (run: Promise<unknown>): Promise<SpeechPackError> => {
  try {
    await run
  } catch (err) {
    return err as SpeechPackError
  }
  throw new Error('expected the download to fail')
}

const rangeStart = (header: string | null): number => Number(/^bytes=(\d+)-$/.exec(header ?? '')?.[1])

describe('downloadVerified against the fake pack server', () => {
  it('resumes a transfer cut at 30% with Range and a matching If-Range', async () => {
    const cut = Math.floor(body.length * 0.3)
    await downloadVerified(cutRequest(cut), deps())
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
    expect(server.requests).toHaveLength(2)
    expect(server.requests[1].ifRange).toBe('"fake-pack-v1"')
    expect(rangeStart(server.requests[1].range)).toBe(cut)
  })

  it('continues a partial written by an earlier process that used the same persisted scope', async () => {
    const cut = 60_000
    expect(
      (await failure(downloadVerified(cutRequest(cut, { resumeScope: 'persisted' }), deps({ maxAttempts: 1 })))).kind
    ).toBe('offline')
    expect(existsSync(join(dir, 'model.bin'))).toBe(false)
    // A "new process": new deps, same scope.
    await downloadVerified(request({ resumeScope: 'persisted' }), deps())
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
    expect(rangeStart(server.requests.at(-1)?.range ?? null)).toBe(cut)
  })

  it('discards a partial whose scope differs and restarts from zero', async () => {
    await failure(downloadVerified(cutRequest(60_000, { resumeScope: 'old' }), deps({ maxAttempts: 1 })))
    const before = server.requests.length
    await downloadVerified(request({ resumeScope: 'new' }), deps())
    expect(server.requests.slice(before).every((entry) => entry.range === null)).toBe(true)
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
  })

  it('restarts from zero when the validator changed between the cut and the resume', async () => {
    await failure(downloadVerified(cutRequest(60_000, { resumeScope: 's' }), deps({ maxAttempts: 1 })))
    server.changeEtag()
    const before = server.requests.length
    await downloadVerified(request({ resumeScope: 's' }), deps())
    const sent = server.requests.slice(before)
    expect(sent[0].range).not.toBeNull()
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
  })

  it('retries from zero after one flipped byte and then succeeds', async () => {
    server.flipByte(1234)
    await downloadVerified(request(), deps())
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
    expect(server.requests).toHaveLength(2)
    expect(server.requests[1].range).toBeNull()
  })

  it('reports tamper when the bytes are wrong twice, with no destination and no partial left', async () => {
    server.flipByte(1234, 2)
    const error = await failure(downloadVerified(request(), deps()))
    expect(error.kind).toBe('tamper')
    expect(existsSync(join(dir, 'model.bin'))).toBe(false)
    expect(existsSync(join(dir, 'model.bin.partial'))).toBe(false)
    expect(existsSync(join(dir, 'model.bin.partial.json'))).toBe(false)
  })

  it('honours Retry-After on a 503 and still finishes', async () => {
    server.status(503, 7)
    await downloadVerified(request(), deps())
    expect(Math.max(...sleeps)).toBeGreaterThanOrEqual(7_000)
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
  })

  it('caps a very long Retry-After', async () => {
    server.status(503, 100_000)
    await downloadVerified(request(), deps({ retryAfterCapMs: 5_000 }))
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(5_000)
  })

  it('reports captive for an HTML page served as the file', async () => {
    server.html()
    expect((await failure(downloadVerified(request(), deps()))).kind).toBe('captive')
  })

  it('reports offline after the attempt budget when connections are refused', async () => {
    server.refuseConnections()
    const error = await failure(downloadVerified(request(), deps({ maxAttempts: 3 })))
    expect(error.kind).toBe('offline')
    expect(existsSync(join(dir, 'model.bin'))).toBe(false)
  })

  it('paces to the byte-rate cap through the injected clock', async () => {
    const cap = 50_000
    await downloadVerified(request(), deps({ maxBytesPerSecond: cap }))
    const total = sleeps.reduce((sum, ms) => sum + ms, 0)
    expect(total).toBeGreaterThanOrEqual((body.length / cap) * 1000 * 0.95)
    expect(total).toBeLessThanOrEqual((body.length / cap) * 1000 * 1.05)
    expect(readFileSync(join(dir, 'model.bin')).equals(body)).toBe(true)
  })

  it('does not pace when no cap is set', async () => {
    await downloadVerified(request(), deps())
    expect(sleeps).toEqual([])
  })

  it('stops promptly when aborted during a pacing pause and keeps the partial', async () => {
    const controller = new AbortController()
    let paused!: () => void
    const reachedPause = new Promise<void>((resolve) => {
      paused = resolve
    })
    const transfer = downloadVerified(
      request({ signal: controller.signal, resumeScope: 's' }),
      deps(
        { maxBytesPerSecond: 1_000 },
        {
          sleep: () => {
            paused()
            return new Promise<void>(() => undefined)
          }
        }
      )
    )
    await reachedPause
    controller.abort(new SpeechPackError('cancelled', 'paused'))
    expect((await failure(transfer)).kind).toBe('cancelled')
    expect(existsSync(join(dir, 'model.bin.partial'))).toBe(true)
    expect(existsSync(join(dir, 'model.bin'))).toBe(false)
  })
})

describe('createPacer', () => {
  it('means unlimited for an absent, infinite or non-positive cap', () => {
    for (const cap of [undefined, Infinity, 0, -5, Number.NaN]) expect(createPacer(cap, () => 0)).toBeNull()
  })

  it('asks for the time the bytes should have taken, and nothing when the link is already slow', () => {
    let now = 0
    const pace = createPacer(1_000, () => now)
    expect(pace?.(500)).toBe(500)
    now = 500
    expect(pace?.(500)).toBe(500)
    now = 5_000
    expect(pace?.(100)).toBe(100)
    now = 5_400
    expect(pace?.(100)).toBe(0)
  })
})
