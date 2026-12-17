/**
 * The speech-pack engine with the PRODUCTION self-test path (runSpeechPackSelfTest, the real pinned en.wav) and a
 * small pack shaped like the real one: four files named as the Parakeet pack names them, one of them cut mid-transfer
 * and resumed. Only the utility host is replaced (it answers the way the real recognizer does).
 *
 * Regression: the shipped en.wav is 24 kHz. The self-test used to refuse it, every pack then failed activation and the
 * failure was reported as `tamper` although all four files matched their pins (QA, R4).
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSpeechPackEngine } from './engine'
import { PARAKEET_TDT_V3_INT8, SELF_TEST_FIXTURE, type SpeechPackComponent } from './manifest'
import { runSpeechPackSelfTest, type SpeechPackHostFork } from './self-test'
import { rangeHandler, serve, sha256Hex, type FixtureServer } from './test-helpers/test-server.fixture'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('Unexpected real utility host in injected-host test')
    }
  }
}))

const PHRASE = 'Ask not what your country can do for you, ask what you can do for your country.'
const FIXTURE = join(__dirname, '../../../../../resources/speech-pack-fixtures/en.wav')

/** Answers like the Parakeet host: acknowledges the warmup, then returns the phrase for the fixture audio. */
class AnsweringHost {
  private listeners = new Map<string, Array<(value: unknown) => void>>()
  killed = false
  pcmFrames = 0
  on(event: string, listener: (value: unknown) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
  }
  postMessage(message: Record<string, unknown>): void {
    const reply = (value: unknown): void => queueMicrotask(() => this.emit('message', value))
    if (message.type === 'warmup') reply({ type: 'result', id: message.id })
    if (message.type === 'transcribe') {
      this.pcmFrames = (message.pcm as ArrayBuffer).byteLength / 4
      reply({ type: 'result', id: message.id, text: PHRASE })
    }
  }
  kill(): void {
    this.killed = true
    queueMicrotask(() => this.emit('exit', 0))
  }
  emit(event: string, value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value)
  }
}

const FILES = PARAKEET_TDT_V3_INT8.files.map((file) => file.path)
const sizes: Record<string, number> = {
  'encoder.int8.onnx': 120_000,
  'decoder.int8.onnx': 11_000,
  'joiner.int8.onnx': 6_000,
  'tokens.txt': 900
}
const contents: Record<string, Buffer> = Object.fromEntries(FILES.map((path) => [path, randomBytes(sizes[path])]))

let dir: string
let root: string
let server: FixtureServer | undefined
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speech-pack-prod-self-test-'))
  root = join(dir, 'packs')
  mkdirSync(root)
})
afterEach(async () => {
  await server?.close()
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})

const component = (base: string): SpeechPackComponent => ({
  id: PARAKEET_TDT_V3_INT8.id,
  version: '1',
  files: FILES.map((path) => ({ path, bytes: contents[path].length, sha256: sha256Hex(contents[path]) })),
  source: { kind: 'files', baseUrl: `${base}/pin` }
})

const engineFor = (c: SpeechPackComponent, host: AnsweringHost) =>
  createSpeechPackEngine({
    rootDir: root,
    fixtureWavPath: FIXTURE,
    fixture: SELF_TEST_FIXTURE,
    selfTest: (input) => runSpeechPackSelfTest({ ...input, fork: (() => host) as unknown as SpeechPackHostFork }),
    components: [c],
    sleep: async () => undefined,
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    emitIntervalMs: 0
  })

describe('speech-pack engine with the production self-test and the real fixture', () => {
  it('activates a pack whose largest file was cut and resumed, instead of reporting tamper', async () => {
    let cut: () => void = () => undefined
    const cutDone = new Promise<void>((resolve) => (cut = resolve))
    server = await serve((req, res, index) => {
      const key = decodeURIComponent((req.url ?? '').replace(/^\/pin\//, ''))
      const body = contents[key]
      if (!body) {
        res.statusCode = 404
        res.end()
        return
      }
      rangeHandler(body, key === 'encoder.int8.onnx' ? { cutFirstAt: 40_000, dropFirstAfter: cutDone } : {})(
        req,
        res,
        index
      )
    })
    const c = component(server.base)
    const host = new AnsweringHost()
    const engine = engineFor(c, host)
    engine.subscribe(({ state }) => {
      if (state.status === 'downloading' && state.bytesDone >= 40_000) cut()
    })
    engine.enqueue([PARAKEET_TDT_V3_INT8.id])
    await engine.whenIdle()
    expect(engine.getState(PARAKEET_TDT_V3_INT8.id)).toEqual({ status: 'ready' })
    expect(host.pcmFrames).toBe(61_521) // 24 kHz fixture handed to the host at 16 kHz
    expect(existsSync(join(root, PARAKEET_TDT_V3_INT8.id, '1', 'encoder.int8.onnx'))).toBe(true)
  })

  it('still reports tamper, with its cause, for a file that was genuinely altered', async () => {
    server = await serve((req, res, index) => {
      const key = decodeURIComponent((req.url ?? '').replace(/^\/pin\//, ''))
      const body = contents[key]
      // Flip the first byte: writing a fixed byte left the file unchanged whenever randomBytes had drawn that byte.
      const altered =
        key === 'joiner.int8.onnx' ? Buffer.concat([Buffer.from([(body[0] ?? 0) ^ 0xff]), body.subarray(1)]) : body
      rangeHandler(altered)(req, res, index)
    })
    const engine = engineFor(component(server.base), new AnsweringHost())
    engine.enqueue([PARAKEET_TDT_V3_INT8.id])
    await engine.whenIdle()
    expect(engine.getState(PARAKEET_TDT_V3_INT8.id)).toMatchObject({
      status: 'error',
      kind: 'tamper',
      detail: 'downloaded file does not match its pin'
    })
    expect(existsSync(join(root, PARAKEET_TDT_V3_INT8.id, '1'))).toBe(false)
  })

  it('names a failing self-test as the cause instead of silently reporting an empty decode', async () => {
    server = await serve((req, res, index) => {
      const key = decodeURIComponent((req.url ?? '').replace(/^\/pin\//, ''))
      rangeHandler(contents[key])(req, res, index)
    })
    const c = component(server.base)
    const engine = createSpeechPackEngine({
      rootDir: root,
      fixtureWavPath: FIXTURE,
      fixture: SELF_TEST_FIXTURE,
      selfTest: async () => {
        throw new Error('Speech-pack recognition failed.')
      },
      components: [c],
      sleep: async () => undefined,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
      emitIntervalMs: 0
    })
    engine.enqueue([PARAKEET_TDT_V3_INT8.id])
    await engine.whenIdle()
    expect(engine.getState(PARAKEET_TDT_V3_INT8.id)).toMatchObject({
      status: 'error',
      kind: 'tamper',
      detail: 'self-test failed: Speech-pack recognition failed.'
    })
  })
})
