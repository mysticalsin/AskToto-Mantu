import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAREFUL_WINDOW_SEC } from '../../src/main/careful-pass-runner'
import { vadWindowsFromPcm } from '@shared/vad'
import {
  liveAsrModelDir,
  liveModelFiles,
  resolveLiveAsrModelDir,
  scoreFixtureAudio,
  scoreFixtureWithLiveModel
} from './asr-fixture-score'
import { wordErrorRate } from './word-error-rate'

/**
 * Ceilings for a wrong hypothesis. Exact text scores 0. Empty text and the clip id sit above these.
 * The scorer does not own the numbers: a later change must not lower them to make a bad hypothesis pass.
 */
const CLIP_CEILING = {
  'en-numbers': 0.2,
  'en-names': 0.2,
  'fr-greeting': 0.2,
  'fr-numbers': 0.2,
  'mixed-switch': 0.2
} as const

const SR = 16_000
/** Tail the Parakeet host appends before the first decode (parakeet-asr-host TAIL_PAD_SAMPLES). */
const TAIL = Math.round(SR * 0.5)
/** Live Listen hard cap (whisper-worklet-src MAX_SAMPLES). Short clips close before either cap. */
const LIVE_WINDOW_SEC = 6

interface FixtureClip {
  id: string
  lang: string
  path: string
  expected: string
  tags: string[]
}

const MANIFEST = JSON.parse(readFileSync(join(__dirname, 'asr-fixtures/manifest.json'), 'utf8')) as {
  version: number
  clips: FixtureClip[]
}

function ceilingFor(id: string): number {
  const ceiling = CLIP_CEILING[id as keyof typeof CLIP_CEILING]
  if (typeof ceiling !== 'number') throw new Error(`No WER ceiling for ${id}`)
  return ceiling
}

function sineBurst(seconds: number, amplitude: number): Float32Array {
  const n = Math.round(seconds * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i++) buf[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / SR)
  return buf
}

function silence(seconds: number): Float32Array {
  return new Float32Array(Math.round(seconds * SR))
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** One spoken turn. Synthetic, not a recording. The trailing pause lets the production VAD close it. */
function speechClip(): Float32Array {
  return concat([sineBurst(0.6, 0.3), silence(1)])
}

/** Syllable-scale level changes so a long buffer stays speech and the careful cap has to split it. */
function modulated(seconds: number): Float32Array {
  const pcm = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < pcm.length; i++) {
    const amplitude = Math.floor(i / (SR * 0.1)) % 2 === 0 ? 0.08 : 0.02
    pcm[i] = i % 2 === 0 ? amplitude : -amplitude
  }
  return pcm
}

function recognizerReturning(text: string): new (config: unknown) => {
  createStream(): { acceptWaveform(input: { samples: Float32Array }): void }
  decodeAsync(): Promise<void>
  getResult(): { text: string }
} {
  return class {
    createStream(): { acceptWaveform(input: { samples: Float32Array }): void } {
      return { acceptWaveform() {} }
    }
    async decodeAsync(): Promise<void> {}
    getResult(): { text: string } {
      return { text }
    }
  }
}

function recognizerSequence(texts: string[]): new (config: unknown) => {
  createStream(): { acceptWaveform(input: { samples: Float32Array }): void }
  decodeAsync(): Promise<void>
  getResult(): { text: string }
} {
  let n = 0
  return class {
    createStream(): { acceptWaveform(input: { samples: Float32Array }): void } {
      return { acceptWaveform() {} }
    }
    async decodeAsync(): Promise<void> {}
    getResult(): { text: string } {
      const text = texts[n] ?? ''
      n += 1
      return { text }
    }
  }
}

describe('spoken fixture text through the production decode seam', () => {
  it('gives every manifest clip its own ceiling', () => {
    expect(Object.keys(CLIP_CEILING).sort()).toEqual(MANIFEST.clips.map((clip) => clip.id).sort())
    for (const clip of MANIFEST.clips) expect(ceilingFor(clip.id)).toBeGreaterThan(0)
  })

  it('scores 0 when the recognizer returns the clip text, and above the ceiling when it does not', async () => {
    const pcm = speechClip()
    for (const clip of MANIFEST.clips) {
      const perfect = await scoreFixtureAudio(pcm, recognizerReturning(clip.expected))
      expect(perfect.windowsFed).toBe(1)
      expect(perfect.hypothesis).toBe(clip.expected)
      expect(wordErrorRate(clip.expected, perfect.hypothesis)).toBe(0)

      const empty = await scoreFixtureAudio(pcm, recognizerReturning(''))
      expect(empty.windowsFed).toBe(1)
      expect(empty.hypothesis).toBe('')
      expect(wordErrorRate(clip.expected, empty.hypothesis)).toBeGreaterThan(ceilingFor(clip.id))

      const named = await scoreFixtureAudio(pcm, recognizerReturning(clip.id))
      expect(named.hypothesis).toBe(clip.id)
      expect(wordErrorRate(clip.expected, named.hypothesis)).toBeGreaterThan(ceilingFor(clip.id))
    }
  })

  it('feeds en-numbers the careful-pass window, not the fixture text file', async () => {
    const clip = MANIFEST.clips.find((item) => item.id === 'en-numbers')
    expect(clip?.expected.length).toBeGreaterThan(5)
    const pcm = speechClip()
    const careful = vadWindowsFromPcm(pcm, SR, { maxWindowSec: CAREFUL_WINDOW_SEC })
    const live = vadWindowsFromPcm(pcm, SR, { maxWindowSec: LIVE_WINDOW_SEC })
    expect(careful).toEqual(live)
    expect(careful).toHaveLength(1)
    const span = careful[0]
    expect(span).toBeTruthy()
    const window = pcm.subarray(span!.start, span!.end)
    const seen: Float32Array<ArrayBufferLike>[] = []
    const score = await scoreFixtureAudio(
      pcm,
      class {
        createStream(): { acceptWaveform(input: { samples: Float32Array }): void } {
          const stream: {
            samples: Float32Array<ArrayBufferLike>
            acceptWaveform(input: { samples: Float32Array<ArrayBufferLike> }): void
          } = {
            samples: new Float32Array(),
            acceptWaveform(input): void {
              stream.samples = input.samples
              seen.push(input.samples)
            }
          }
          return stream
        }
        async decodeAsync(): Promise<void> {}
        getResult(stream: { samples: Float32Array }): { text: string } {
          const fed = stream.samples
          if (fed.length !== window.length + TAIL) return { text: '' }
          for (let i = 0; i < window.length; i++) if (fed[i] !== window[i]) return { text: '' }
          for (let i = window.length; i < fed.length; i++) if (fed[i] !== 0) return { text: '' }
          return { text: clip!.expected }
        }
      }
    )
    expect(seen).toHaveLength(1)
    expect(score.windowsFed).toBe(1)
    expect(score.hypothesis).toBe(clip!.expected)
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBe(0)
  })

  it('rejects a long wrong hypothesis that would pass a length check', async () => {
    const clip = MANIFEST.clips.find((item) => item.id === 'en-names')
    expect(clip).toBeTruthy()
    const wrong = 'abcdef'
    expect(wrong.length).toBeGreaterThanOrEqual(5)
    const score = await scoreFixtureAudio(speechClip(), recognizerReturning(wrong))
    expect(score.hypothesis).toBe(wrong)
    expect(score.hypothesis.length).toBeGreaterThanOrEqual(5)
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('treats case as the same words', async () => {
    const clip = MANIFEST.clips.find((item) => item.id === 'fr-greeting')
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(speechClip(), recognizerReturning(clip!.expected.toUpperCase()))
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBe(0)
  })

  it('joins two production windows in order', async () => {
    const pcm = concat([sineBurst(0.6, 0.3), silence(1), sineBurst(0.6, 0.3), silence(1)])
    const spans = vadWindowsFromPcm(pcm, SR, { maxWindowSec: CAREFUL_WINDOW_SEC })
    expect(spans).toHaveLength(2)
    const score = await scoreFixtureAudio(pcm, recognizerSequence(['alpha', 'beta']))
    expect(score.windowsFed).toBe(2)
    expect(score.hypothesis).toBe('alpha beta')
    expect(wordErrorRate('alpha beta', score.hypothesis)).toBe(0)
  })

  it('keeps parallel clips on their own recognizers', async () => {
    const pcm = speechClip()
    const [first, second] = await Promise.all([
      scoreFixtureAudio(pcm, recognizerReturning('alpha one')),
      scoreFixtureAudio(pcm, recognizerReturning('beta two'))
    ])
    expect(first.hypothesis).toBe('alpha one')
    expect(second.hypothesis).toBe('beta two')
  })

  it('does not invent the fixture text when the recognizer throws', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(
      speechClip(),
      class {
        createStream(): { acceptWaveform(input: { samples: Float32Array }): void } {
          return { acceptWaveform() {} }
        }
        async decodeAsync(): Promise<void> {
          throw new Error('recognizer blew up')
        }
        getResult(): { text: string } {
          return { text: clip!.expected }
        }
      }
    )
    expect(score.windowsFed).toBe(1)
    expect(score.hypothesis).toBe('')
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('drops a whitespace-only hypothesis', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(speechClip(), recognizerReturning('   \n\t  '))
    expect(score.hypothesis).toBe('')
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('scores an empty buffer as no windows even if the recognizer would echo the fixture text', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(new Float32Array(), recognizerReturning(clip!.expected))
    expect(score.windowsFed).toBe(0)
    expect(score.hypothesis).toBe('')
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('scores silence as no windows even if the recognizer would echo the fixture text', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(silence(2), recognizerReturning(clip!.expected))
    expect(score.windowsFed).toBe(0)
    expect(score.hypothesis).toBe('')
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('does not mutate the caller PCM', async () => {
    const pcm = speechClip()
    const before = pcm.slice()
    await scoreFixtureAudio(pcm, recognizerReturning('hello there friend'))
    expect(Array.from(pcm)).toEqual(Array.from(before))
  })

  it('refuses audio that is not Float32 PCM', async () => {
    const Recognizer = recognizerReturning('hello there friend')
    await expect(scoreFixtureAudio(null as unknown as Float32Array, Recognizer)).rejects.toThrow(/Float32/)
    await expect(scoreFixtureAudio([] as unknown as Float32Array, Recognizer)).rejects.toThrow(/Float32/)
    const wide = new Float64Array(SR)
    await expect(scoreFixtureAudio(wide as unknown as Float32Array, Recognizer)).rejects.toThrow(/Float32/)
  })

  it('does not keep a non-finite window as the fixture text', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const pcm = speechClip()
      pcm[10] = bad
      const score = await scoreFixtureAudio(pcm, recognizerReturning(clip!.expected))
      expect(score.hypothesis).toBe('')
      expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
    }
  })

  it('names the four Parakeet files on a Windows or POSIX model directory', () => {
    for (const dir of ['C:\\Parakeet', '/models', 'models']) {
      const files = liveModelFiles(dir)
      expect(basename(files.encoder)).toBe('encoder.int8.onnx')
      expect(basename(files.decoder)).toBe('decoder.int8.onnx')
      expect(basename(files.joiner)).toBe('joiner.int8.onnx')
      expect(basename(files.tokens)).toBe('tokens.txt')
    }
  })

  it('leaves the live model off unless ASKTOTO_ASR_EVAL is 1 and every model file exists', () => {
    const probe = (): boolean => {
      throw new Error('probed')
    }
    expect(resolveLiveAsrModelDir({ evalFlag: undefined, modelDir: '/secret' }, probe)).toBeNull()
    expect(resolveLiveAsrModelDir({ evalFlag: 'true', modelDir: '/secret' }, probe)).toBeNull()
    expect(resolveLiveAsrModelDir({ evalFlag: '1 ', modelDir: '/secret' }, probe)).toBeNull()
    expect(resolveLiveAsrModelDir({ evalFlag: '1', modelDir: '   ' }, probe)).toBeNull()
    expect(resolveLiveAsrModelDir({ evalFlag: '1' }, () => true)).toBeNull()
    const partial = (file: string): boolean => file.endsWith('tokens.txt')
    expect(resolveLiveAsrModelDir({ evalFlag: '1', modelDir: '/models' }, partial)).toBeNull()
    expect(resolveLiveAsrModelDir({ evalFlag: '1', modelDir: '  /models  ' }, () => true)).toBe('/models')
    expect(resolveLiveAsrModelDir({ evalFlag: '1', modelDir: '/a', perfModelDir: '/b' }, () => true)).toBe('/a')
    expect(resolveLiveAsrModelDir({ evalFlag: '1', perfModelDir: '/perf' }, () => true)).toBe('/perf')
    if (process.env.ASKTOTO_ASR_EVAL === '1') {
      const dir = liveAsrModelDir()
      if (dir !== null) expect(dir.length).toBeGreaterThan(0)
    } else {
      expect(liveAsrModelDir()).toBeNull()
    }
  })

  it('treats a missing recognizer result as no words', async () => {
    const clip = MANIFEST.clips[0]
    expect(clip).toBeTruthy()
    const score = await scoreFixtureAudio(
      speechClip(),
      class {
        createStream(): { acceptWaveform(input: { samples: Float32Array }): void } {
          return { acceptWaveform() {} }
        }
        async decodeAsync(): Promise<void> {}
        getResult(): undefined {
          return undefined
        }
      }
    )
    expect(score.windowsFed).toBe(1)
    expect(score.hypothesis).toBe('')
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBeGreaterThan(ceilingFor(clip!.id))
  })

  it('splits a buffer longer than one careful window instead of decoding it as one slab', async () => {
    const pcm = concat([modulated(25), silence(1)])
    const spans = vadWindowsFromPcm(pcm, SR, { maxWindowSec: CAREFUL_WINDOW_SEC })
    expect(spans.length).toBeGreaterThan(1)
    for (const span of spans) expect(span.end - span.start).toBeLessThanOrEqual(Math.round(SR * CAREFUL_WINDOW_SEC))
    const score = await scoreFixtureAudio(pcm, recognizerReturning('word'))
    expect(score.windowsFed).toBe(spans.length)
    const words = score.hypothesis.split(' ').filter(Boolean)
    expect(words).toEqual(Array.from({ length: spans.length }, () => 'word'))
  })

  it('refuses a live score when the model directory is incomplete', async () => {
    await expect(scoreFixtureWithLiveModel(speechClip(), 'missing-parakeet-model')).rejects.toThrow(
      'Parakeet model directory is incomplete.'
    )
  })
})

const liveDir = liveAsrModelDir()

describe.skipIf(liveDir === null)('live Parakeet model', () => {
  it('scores one synthetic clip with the real recognizer only when a model directory is present', async () => {
    const dir = liveAsrModelDir()
    expect(dir).toEqual(expect.any(String))
    const clip = MANIFEST.clips.find((item) => item.id === 'en-numbers')
    expect(clip).toBeTruthy()
    const score = await scoreFixtureWithLiveModel(speechClip(), dir as string)
    expect(score.windowsFed).toBeGreaterThan(0)
    expect(score.hypothesis.trim().length).toBeGreaterThanOrEqual(5)
    expect(wordErrorRate(clip!.expected, score.hypothesis)).toBe(0)
  }, 180_000)
})
