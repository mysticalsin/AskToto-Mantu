/** Real-model window analysis through the helper entry with a fake port. Soft-skips (like the real extractor test
 *  in speaker-id.test.ts) when the models or the generated fixture are absent:
 *    node scripts/fetch-speaker-model.mjs
 *    node scripts/qa/make-speaker-fixture.mjs --out "$TMPDIR/spk-fixture"      (set SPEAKER_FIXTURE_DIR to use another folder) */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from './speaker-embedding-host'

const modelDir = join(process.cwd(), 'resources', 'models', 'speaker')
const embeddingModel = join(modelDir, 'embedding.onnx')
const segmentationModel = join(modelDir, 'segmentation.onnx')
const fixtureDir = process.env.SPEAKER_FIXTURE_DIR ?? join(process.env.TMPDIR ?? tmpdir(), 'spk-fixture')
const SR = 16_000

function readWav(path: string): Float32Array {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (id === 'data') {
      const count = Math.min(size, buf.length - offset - 8) >> 1
      return Float32Array.from({ length: count }, (_, i) => buf.readInt16LE(offset + 8 + i * 2) / 32768)
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`No data chunk in ${path}`)
}

interface Reply {
  type: string
  id: string
  turns?: Array<{ start: number; end: number; local: number }>
  speakers?: Array<{ local: number; speechMs: number; embedding: ArrayBuffer | null }>
  message?: string
}

function ready(): boolean {
  const needed = [
    embeddingModel,
    segmentationModel,
    join(fixtureDir, 'them-one-voice.wav'),
    join(fixtureDir, 'them-two-voices.wav'),
    join(fixtureDir, 'truth.json')
  ]
  const missing = needed.filter((path) => !existsSync(path))
  if (missing.length > 0) {
    console.warn(`[speaker-diarize it] skipped, missing: ${missing.join(', ')}`)
    return false
  }
  return true
}

/** One diarize round trip through the real helper entry. */
async function analyse(samples: Float32Array): Promise<Reply | null> {
  let native: unknown
  try {
    native = createRequire(__filename)('sherpa-onnx-node')
  } catch {
    console.warn('[speaker-diarize it] skipped, sherpa addon unavailable on this machine')
    return null
  }
  return new Promise<Reply>((resolve) => {
    let listener: ((event: unknown) => void) | null = null
    const port: SpeakerEmbeddingHostPort = {
      on: (_event, fn) => {
        listener = fn
      },
      postMessage: (message) => resolve(message as unknown as Reply)
    }
    attachSpeakerEmbeddingHost(port, { loadSherpa: () => native, logError: vi.fn() })
    const pcm = new Float32Array(samples).buffer
    listener!({ data: { type: 'diarize', id: 'real', model: embeddingModel, segmentation: segmentationModel, pcm } })
  })
}

describe('real window analysis (soft-skip when models or fixture absent)', () => {
  it('finds one local speaker with a 512-dim embedding in a 6 s single-voice window', async () => {
    if (!ready()) return
    const voice = readWav(join(fixtureDir, 'them-one-voice.wav'))
    const reply = await analyse(voice.subarray(0, 6 * SR))
    if (!reply) return
    expect(reply.type, reply.message).toBe('result')
    expect(reply.speakers).toHaveLength(1)
    expect(new Float32Array(reply.speakers![0].embedding!)).toHaveLength(512)
  }, 60_000)

  it('finds two local speakers in a window cut across the first change of voice', async () => {
    if (!ready()) return
    const truth = JSON.parse(readFileSync(join(fixtureDir, 'truth.json'), 'utf8')) as Array<{
      startMs: number
      voice: string
    }>
    const boundaryMs = truth.find((t, i) => i > 0 && t.voice !== truth[i - 1].voice)!.startMs
    const two = readWav(join(fixtureDir, 'them-two-voices.wav'))
    const from = Math.max(0, Math.round(((boundaryMs - 3000) / 1000) * SR))
    const reply = await analyse(two.subarray(from, from + 6 * SR))
    if (!reply) return
    expect(reply.type, reply.message).toBe('result')
    expect(reply.speakers).toHaveLength(2)
  }, 60_000)

  it('accepts a 2 s window', async () => {
    if (!ready()) return
    const voice = readWav(join(fixtureDir, 'them-one-voice.wav'))
    const reply = await analyse(voice.subarray(SR, 3 * SR))
    if (!reply) return
    expect(reply.type, reply.message).toBe('result')
  }, 60_000)
})
