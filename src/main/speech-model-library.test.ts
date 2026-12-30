import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SPEECH_MODELS } from '@shared/speech-model-table'
import { readChosenTier } from './speech-chosen-tier'
import { createSpeechModelLibrary, type SpeechModelLibraryDeps } from './speech-model-library'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const BODY = 'weights'
const GIB = 1024 ** 3

function harness(over: Partial<SpeechModelLibraryDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'metis-models-'))
  roots.push(root)
  let engine = 'whisper'
  const fetchImpl = vi.fn(async () => new Response(BODY))
  const file = { filename: 'model.onnx', bytes: BODY.length, sha256: createHash('sha256').update(BODY).digest('hex') }
  const library = createSpeechModelLibrary({
    settings: () => ({ asrEngine: engine, asrLanguage: 'auto' }),
    setEngine: (next) => {
      engine = next
    },
    lockedEngine: () => null,
    changed: () => {},
    blocked: () => null,
    pc: () => ({ totalMemoryBytes: 8 * GIB, availableMemoryBytes: 4 * GIB, cpuCores: 4, freeDiskBytes: 40 * GIB }),
    osLocale: () => 'en-US',
    speed: async () => null,
    tier: (row) =>
      row.engine === 'parakeet'
        ? null
        : {
            root: join(root, row.engine),
            baseUrl: `https://huggingface.co/x/resolve/${'a'.repeat(40)}`,
            files: [file]
          },
    fetchImpl,
    releaseHost: async () => {},
    stopAutomatic: async () => {},
    parakeet: { state: () => ({ ready: false, included: false, update: false }), download: vi.fn(), cancel: vi.fn() },
    ...over
  })
  const card = async (id: string) => (await library.list()).find((entry) => entry.id === id)!
  return { library, card, root, fetchImpl, engine: () => engine }
}

describe('the models a person can download themselves', () => {
  it('lists every model, marks the one picked for this PC and warns about a slow one', async () => {
    const h = harness()
    expect((await h.library.list()).map((c) => c.id)).toHaveLength(6)
    expect((await h.card('cohere-transcribe-2-nano')).picked).toBe(true)
    expect((await h.card('parakeet-v3')).problem).toBeDefined()
    expect((await h.card('whisper-turbo')).state).toBe('not-downloaded')
  })

  it('shows a model whose engine cannot run here as such, with Whisper in use instead', async () => {
    let works = true
    const h = harness({
      settings: () => ({ asrEngine: 'tinyasr', asrLanguage: 'auto' }),
      runnable: async (row) => works || row.engine !== 'tinyasr'
    })
    await h.library.act('download', 'tinyasr-v1')
    await h.library.finished('tinyasr-v1')
    works = false
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(async () => expect((await h.card('whisper-base')).state).toBe('in-use'))
    await vi.waitFor(async () => expect((await h.card('tinyasr-v1')).state).toBe('selected'))
    expect((await h.card('tinyasr-v1')).problem).toBe('component')
    expect((await h.card('tinyasr-v1')).whisperStandsIn).toBe(true)
    // The size is that of the files the meeting language needs.
    expect((await h.card('tinyasr-v1')).downloadBytes).toBe(BODY.length)
  })

  it('downloads nothing for a model that cannot run here, and names Whisper only for the chosen one', async () => {
    const h = harness({ runnable: async (row) => row.engine !== 'tinyasr' })
    await h.library.act('download', 'tinyasr-v1')
    await h.library.finished('tinyasr-v1')
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect((await h.card('tinyasr-v1')).state).toBe('not-downloaded')
    expect((await h.card('tinyasr-v1')).whisperStandsIn).toBeUndefined()
  })

  it('downloads, uses and removes the model the person asked for', async () => {
    const h = harness()
    await h.library.act('download', 'whisper-small')
    await vi.waitFor(async () => expect((await h.card('whisper-small')).state).not.toBe('downloading'))
    await h.library.act('use', 'whisper-small')
    expect((await h.card('whisper-small')).state).toBe('in-use')
    expect(await readChosenTier(join(h.root, 'whisper'))).toBe('whisper-small')
    await h.library.act('remove', 'whisper-small')
    expect((await h.card('whisper-small')).state).toBe('not-downloaded')
    expect(existsSync(join(h.root, 'whisper', '.user-removed'))).toBe(true)
  })

  it('calls the chosen model selected, not in use, while meetings run on cloud speech', async () => {
    let cloud = false
    const h = harness({
      settings: () => ({
        asrEngine: 'whisper',
        asrLanguage: 'auto',
        ...(cloud ? { brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } } : {})
      })
    })
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(async () => expect((await h.card('whisper-base')).state).toBe('in-use'))
    cloud = true
    expect((await h.card('whisper-base')).state).toBe('selected')
  })

  it('calls Whisper in use and Parakeet selected for a language Parakeet lacks', async () => {
    const h = harness({
      settings: () => ({ asrEngine: 'parakeet', asrLanguage: 'Japanese' }),
      parakeet: { state: () => ({ ready: true, included: true, update: false }), download: vi.fn(), cancel: vi.fn() }
    })
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(async () => expect((await h.card('whisper-base')).state).toBe('in-use'))
    expect((await h.card('parakeet-v3')).state).toBe('selected')
  })

  it('tells the live feed after a download, a choice and a removal', async () => {
    const changed = vi.fn()
    const h = harness({ changed })
    await h.library.act('download', 'whisper-small')
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    await h.library.act('use', 'whisper-small')
    expect(changed).toHaveBeenCalledTimes(2)
    await h.library.act('remove', 'whisper-small')
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('never names a model the organization blocked as the one picked for this computer', async () => {
    const h = harness({ lockedEngine: () => 'whisper' })
    const picked = (await h.library.list()).filter((card) => card.picked)
    expect(picked.map((card) => card.state)).not.toContain('blocked')
    expect(picked).toHaveLength(1)
  })

  it('downloads nothing the organization does not allow', async () => {
    const h = harness({ blocked: () => 'Your organization manages this' })
    await h.library.act('download', 'whisper-base')
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect((await h.card('whisper-base')).error).toBe('Your organization manages this')
    const locked = harness({ lockedEngine: () => 'whisper' })
    expect((await locked.card('cohere-transcribe-2-nano')).state).toBe('blocked')
    await locked.library.act('use', 'cohere-transcribe-2-nano')
    expect(locked.engine()).toBe('whisper')
  })

  it('says why a download failed', async () => {
    const h = harness({ fetchImpl: async () => new Response('', { status: 404 }) })
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(async () => expect((await h.card('whisper-base')).state).toBe('failed'))
  })
})

describe('"Try again" after a download the app started by itself was cut', () => {
  /** What the cut left: the automatic installer's `.part`, and the card saying it failed. */
  function cut(h: ReturnType<typeof harness>, suffix = '.part'): string {
    const dir = join(h.root, 'whisper', 'whisper-base')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `model.onnx${suffix}`), BODY.slice(0, 3))
    return join(dir, `model.onnx${suffix}`)
  }
  /** An installer that holds its download open until it is stopped or let through. */
  function installer() {
    let finish = (): void => {}
    let fail = (_error: Error): void => {}
    const install = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve
          fail = reject
        })
    )
    const stop = vi.fn(() => finish())
    return { install, stop, finish: () => finish(), fail: (error: Error) => fail(error) }
  }

  it('goes on with the installer that started it, showing its progress and never "failed" meanwhile', async () => {
    const own = installer()
    let automatic: { progress?: number; error?: string } = { error: 'Check the connection' }
    const h = harness({ own: async () => own, automatic: async () => automatic })
    const part = cut(h)
    const other = cut(h, '.partial')
    await h.library.act('download', 'whisper-base')
    expect((await h.card('whisper-base')).state).toBe('downloading')
    await vi.waitFor(() => expect(own.install).toHaveBeenCalledTimes(1))
    automatic = { progress: 0.4 }
    expect((await h.card('whisper-base')).progress).toBe(0.4)
    // A second press adds no second writer.
    await h.library.act('download', 'whisper-base')
    expect(own.install).toHaveBeenCalledTimes(1)
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(part)).toBe(true)
    expect(existsSync(other)).toBe(false)
    automatic = {}
    own.finish()
    await h.library.finished('whisper-base')
  })

  it('says why when it is cut again', async () => {
    const own = installer()
    const h = harness({ own: async () => own })
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(() => expect(own.install).toHaveBeenCalled())
    own.fail(new Error('Not enough free disk space'))
    await h.library.finished('whisper-base')
    expect(await h.card('whisper-base')).toMatchObject({ state: 'failed', error: 'Not enough free disk space' })
  })

  it('stops that installer for Stop and for Remove, and removes only once it has ended', async () => {
    const own = installer()
    const h = harness({ own: async () => own })
    await h.library.act('download', 'whisper-base')
    await vi.waitFor(() => expect(own.install).toHaveBeenCalled())
    await h.library.act('cancel', 'whisper-base')
    await h.library.finished('whisper-base')
    expect(own.stop).toHaveBeenCalledTimes(1)
    expect((await h.card('whisper-base')).state).toBe('not-downloaded')

    await h.library.act('download', 'whisper-base')
    await vi.waitFor(() => expect(own.install).toHaveBeenCalledTimes(2))
    const part = cut(h)
    await h.library.act('remove', 'whisper-base')
    expect(own.stop).toHaveBeenCalledTimes(2)
    expect(existsSync(part)).toBe(false)
  })

  it('counts the unusable part as free room, and drops it, when that installer cannot run', async () => {
    const needed = SPEECH_MODELS.find((row) => row.id === 'whisper-base')!.downloadBytes + 512 * 1024 * 1024
    let part = ''
    const h = harness({
      own: async () => null,
      pc: () => ({
        totalMemoryBytes: 8 * GIB,
        availableMemoryBytes: 4 * GIB,
        cpuCores: 4,
        // Room for the model only once the three bytes of the part are given back.
        freeDiskBytes: part && existsSync(part) ? needed - 3 : needed
      })
    })
    part = cut(h)
    await h.library.act('download', 'whisper-base')
    await h.library.finished('whisper-base')
    expect(existsSync(part)).toBe(false)
    expect((await h.card('whisper-base')).state).toBe('in-use')
  })

  it('keeps the part when there is too little room even without it', async () => {
    const h = harness({
      own: async () => null,
      pc: () => ({ totalMemoryBytes: 8 * GIB, availableMemoryBytes: 4 * GIB, cpuCores: 4, freeDiskBytes: 0 })
    })
    const part = cut(h)
    await h.library.act('download', 'whisper-base')
    await h.library.finished('whisper-base')
    expect(existsSync(part)).toBe(true)
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(await h.card('whisper-base')).toMatchObject({ state: 'failed', error: 'Not enough free disk space' })
  })
  it('counts what its own downloader goes on from as room, and keeps it', async () => {
    const needed = SPEECH_MODELS.find((row) => row.id === 'whisper-turbo')!.downloadBytes + 512 * 1024 * 1024
    const h = harness({
      // Room for the model only with the three bytes that already arrived.
      pc: () => ({ totalMemoryBytes: 8 * GIB, availableMemoryBytes: 4 * GIB, cpuCores: 4, freeDiskBytes: needed - 3 })
    })
    const dir = join(h.root, 'whisper', 'whisper-turbo')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'model.onnx.partial'), BODY.slice(0, 3))
    // Without the validator beside it the downloader would start this file over.
    writeFileSync(join(dir, 'model.onnx.partial.json'), JSON.stringify({ validator: '"v1"' }))
    h.fetchImpl.mockImplementation(async () => new Response('', { status: 404 }))
    await h.library.act('download', 'whisper-turbo')
    await h.library.finished('whisper-turbo')
    expect(h.fetchImpl).toHaveBeenCalled()
    expect(existsSync(join(dir, 'model.onnx.partial'))).toBe(true)
  })
})

describe('a model whose files follow the meeting language', () => {
  it('fetches the files asked for while it was still downloading others', async () => {
    const sha256 = createHash('sha256').update(BODY).digest('hex')
    const named = (filename: string) => ({ filename, bytes: BODY.length, sha256 })
    let language = 'first'
    const root = mkdtempSync(join(tmpdir(), 'metis-models-'))
    roots.push(root)
    const h = harness({
      tier: (row) =>
        row.engine === 'tinyasr'
          ? { root, baseUrl: `https://huggingface.co/x/resolve/${'a'.repeat(40)}`, files: [named(`${language}.bin`)] }
          : null
    })
    await h.library.act('download', 'tinyasr-v1')
    language = 'second'
    await h.library.act('download', 'tinyasr-v1')
    await h.library.finished('tinyasr-v1')
    expect(existsSync(join(root, 'tinyasr-v1', 'first.bin'))).toBe(true)
    expect(existsSync(join(root, 'tinyasr-v1', 'second.bin'))).toBe(true)
  })
})
