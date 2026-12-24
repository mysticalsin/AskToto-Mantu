import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
    expect((await h.library.list()).map((c) => c.id)).toHaveLength(5)
    expect((await h.card('cohere-transcribe-2-nano')).picked).toBe(true)
    expect((await h.card('parakeet-v3')).problem).toBeDefined()
    expect((await h.card('whisper-turbo')).state).toBe('not-downloaded')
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
