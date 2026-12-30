import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { attachParakeetHost, type ParakeetHostPort } from './parakeet-asr-host'
import { TINYASR_TUNING, tinyAsrAddonPaths, type TinyAsrNative, type TinyAsrSpeech } from './tiny-asr-host-engine'

class FakePort extends EventEmitter implements ParakeetHostPort {
  readonly sent: Array<Record<string, unknown>> = []
  postMessage(message: Record<string, unknown>): void {
    this.sent.push(message)
  }
  start(): void {}
}

const root = mkdtempSync(join(tmpdir(), 'metis-tiny-host-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const packed = (name: string): string => {
  const path = join(root, `${name}.gz`)
  writeFileSync(path, gzipSync(name))
  return path
}
const files = {
  kind: 'tinyasr' as const,
  packs: [
    { path: packed('english-pack'), languages: ['en', 'es'] },
    { path: packed('french-pack'), languages: ['fr', 'de'] }
  ],
  detector: packed('detector'),
  voiceDetector: packed('voice')
}
const auto = (side: string, partial = false): TinyAsrSpeech => ({
  candidates: ['en', 'fr'],
  fallback: 'en',
  side,
  partial
})

/** The first sample says which language the made-up detector hears. */
function window(language: 'en' | 'fr' | 'none', seconds = 2): Float32Array {
  const samples = new Float32Array(Math.round(16_000 * seconds)).fill(0.1)
  samples[0] = language === 'fr' ? 0.5 : language === 'none' ? 0.25 : 0.1
  return samples
}

function fakeAddon(answer?: (beam: number, pcm: Float32Array) => string[]) {
  const decoded: Array<{ pack: string; language: string; beam: number; length: number; phrases?: string[] }> = []
  const detect = vi.fn(async (pcm: Float32Array) =>
    pcm[0] === 0.25 ? null : { language: pcm[0] === 0.5 ? 'fr' : 'en', probability: 0.9 }
  )
  const load = vi.fn(async (bytes: Uint8Array) => {
    const pack = Buffer.from(bytes).toString()
    return {
      languages: () => [],
      dispose: () => undefined,
      transcribe: async (pcm: Float32Array, options: { language: string; beam: number; phrases?: string[] }) => {
        decoded.push({ pack, ...options, length: pcm.length })
        const words = answer ? answer(options.beam, pcm) : ['said', options.language]
        return words.map((text) => ({ text, start: 0, end: 1 }))
      }
    }
  })
  const native: TinyAsrNative = {
    coreVersion: () => 'made-up',
    load,
    loadDetector: async () => ({ detect, dispose: () => undefined })
  }
  return { native, decoded, detect, load }
}

function host(addon: () => TinyAsrNative) {
  const port = new FakePort()
  attachParakeetHost(port, { loadTinyAsr: addon, loadSherpa: vi.fn(), logError: vi.fn() })
  let next = 0
  return async (samples: Float32Array, speech: TinyAsrSpeech, over: Record<string, unknown> = {}) => {
    const id = `r${++next}`
    const pcm = new Float32Array(samples).buffer
    port.emit('message', { data: { type: 'transcribe', id, files, pcm, speech, ...over } })
    await vi.waitFor(() => expect(port.sent.some((message) => message.id === id)).toBe(true))
    return port.sent.find((message) => message.id === id)!
  }
}

describe('TinyASR in the speech process', () => {
  it('hears each window as it is, in the language detected for it, with its own file', async () => {
    const addon = fakeAddon()
    const send = host(() => addon.native)
    const samples = window('fr')
    expect(await send(samples, auto('them'))).toMatchObject({ type: 'result', text: 'said fr' })
    expect(await send(window('en'), auto('you'))).toMatchObject({ text: 'said en' })
    expect(addon.decoded[0]).toMatchObject({ pack: 'french-pack', beam: TINYASR_TUNING.beam, length: samples.length })
    expect(addon.decoded[1].pack).toBe('english-pack')
    // Both files stay loaded.
    await send(window('fr'), auto('them'))
    expect(addon.load).toHaveBeenCalledTimes(2)
  })

  it('keeps the last language of the same side for a short interim window or no answer', async () => {
    const addon = fakeAddon()
    const send = host(() => addon.native)
    await send(window('fr'), auto('them'))
    expect(await send(window('en', 1), auto('them', true))).toMatchObject({ text: 'said fr' })
    expect(addon.detect).toHaveBeenCalledTimes(1)
    expect(await send(window('none'), auto('them'))).toMatchObject({ text: 'said fr' })
    // The other side has no answer yet: the fallback.
    expect(await send(window('fr', 1), auto('you', true))).toMatchObject({ text: 'said en' })
    // A finished window is detected however short it is.
    expect(await send(window('fr', 1), auto('you'))).toMatchObject({ text: 'said fr' })
  })

  it('takes a variant the detector names for a listed language', async () => {
    const addon = fakeAddon()
    addon.detect.mockResolvedValueOnce({ language: 'ku-Kurmanji', probability: 0.9 })
    const send = host(() => addon.native)
    const kurdish = { ...files, packs: [...files.packs, { path: packed('kurdish-pack'), languages: ['ku'] }] }
    const speech = { candidates: ['en', 'fr', 'ku'], fallback: 'en', side: 'them', partial: false }
    expect(await send(window('en'), speech, { files: kurdish })).toMatchObject({ text: 'said ku-Kurmanji' })
    expect(addon.decoded[0].pack).toBe('kurdish-pack')
  })

  it('needs no detector for one language', async () => {
    const addon = fakeAddon()
    const send = host(() => addon.native)
    const speech = { candidates: ['fr'], fallback: 'fr', side: 'them', partial: false }
    expect(await send(window('en'), speech)).toMatchObject({ text: 'said fr' })
    expect(addon.detect).not.toHaveBeenCalled()
  })

  it('tries an empty window once more with beam 1, and then calls it silence', async () => {
    const some = fakeAddon((beam) => (beam === 1 ? ['found'] : []))
    expect(await host(() => some.native)(window('en'), auto('them'))).toMatchObject({ text: 'found' })
    const none = fakeAddon(() => [])
    expect(await host(() => none.native)(window('en', 3), auto('them'))).toMatchObject({ type: 'result', text: '' })
    const { beam, retryBeam } = TINYASR_TUNING
    expect(none.decoded.map((call) => call.beam)).toEqual([beam, retryBeam, beam])
  })

  it('gives a window that stays empty one last try with silence before and after it', async () => {
    const pad = 16_000 * TINYASR_TUNING.retryPadSeconds
    const addon = fakeAddon((_beam, pcm) => (pcm[0] === 0 ? ['found'] : []))
    const samples = window('en')
    expect(await host(() => addon.native)(samples, auto('them'))).toMatchObject({ text: 'found' })
    expect(addon.decoded.at(-1)?.length).toBe(samples.length + 2 * pad)
  })

  it('passes the custom terms the addon can take', async () => {
    const addon = fakeAddon()
    await host(() => addon.native)(window('en'), auto('them'), { vocabulary: ['Zyxel', 'x'.repeat(300)] })
    expect(addon.decoded[0].phrases).toEqual(['Zyxel'])
  })

  it('answers with an error, never with silence, when it cannot run', async () => {
    const missing = host(() => {
      throw new Error('The TinyASR component could not be loaded.')
    })
    expect(await missing(window('en'), auto('them'))).toMatchObject({ type: 'error' })
    const failing = fakeAddon(() => {
      throw new Error('the speech library failed')
    })
    expect(await host(() => failing.native)(window('en'), auto('them'))).toMatchObject({ type: 'error' })
    const addon = fakeAddon()
    const broken = join(root, 'broken.gz')
    writeFileSync(broken, 'not packed')
    const damaged = { ...files, packs: [{ path: broken, languages: ['en', 'fr'] }] }
    const answer = await host(() => addon.native)(window('en'), auto('them'), { files: damaged })
    expect(answer).toMatchObject({ type: 'error', message: 'A TinyASR model file is missing or damaged.' })
  })

  it('loads every file of the session for an empty warm-up window', async () => {
    const addon = fakeAddon()
    const port = new FakePort()
    attachParakeetHost(port, { loadTinyAsr: () => addon.native, logError: vi.fn() })
    port.emit('message', { data: { type: 'warmup', id: 'w', files, speech: auto('you') } })
    await vi.waitFor(() => expect(port.sent).toEqual([{ type: 'result', id: 'w' }]))
    expect(addon.load).toHaveBeenCalledTimes(2)
    expect(addon.decoded).toEqual([])
  })
})

describe('where the TinyASR component is looked for', () => {
  it('reaches the development tree from the source folder and from the built chunk', () => {
    const found = tinyAsrAddonPaths('win32', 'x64', '/installed/resources')
    expect(found[0]).toBe(join('/installed/resources', 'tinyasr-core', 'tinyasr-core.win32-x64.node'))
    const here = dirname(fileURLToPath(import.meta.url))
    const tail = join('native', 'tinyasr-core', 'prebuilt', 'tinyasr-core.win32-x64.node')
    expect(found).toContain(join(here, '..', '..', tail))
    expect(found).toContain(join(here, '..', '..', '..', tail))
  })
})
