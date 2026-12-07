import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BASE_CLIPS } from './clips.mjs'
import { assertDuration, cafeBed, ensureLevel, mixAtSnr, pinkNoise, rms } from './audio.mjs'
import { encodeOpus, generationBlock } from './make-corpus.mjs'
import { filesReady, modelLabel, resolveModelDir } from './model-dir.mjs'
import { characterErrorRate, normalizeTranscript, wordConfusions, wordErrorRate } from './normalize.mjs'
import { createSpeakerClusterer } from '../../src/main/speaker-cluster'
import { aaSpread, assertReportHasNoHome, buildReport, percentile, renderMarkdown, scoreClip } from './report.mjs'
import { clusterLabels, diarizationErrorRate, fixtureDiarization } from './diarize.mjs'
import { benchFrenchHint } from './french-hint.mjs'
import { decodeOpus, formatSpread, loadManifest, runBench, selectClips, withTimeout } from './run.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SAMPLE_COUNT = 16_000

function spokenText(clip: { spoken?: string; parts?: { spoken: string }[] }): string {
  if (clip.parts && clip.parts.length > 0) return clip.parts.map((part) => part.spoken).join(' ')
  return clip.spoken || ''
}

describe('asr bench scoring', () => {
  it('folds case, punctuation, and number words', () => {
    expect(normalizeTranscript('Twenty-three.')).toBe('23')
    expect(normalizeTranscript('four thousand two hundred and eighteen')).toBe('4218')
    expect(normalizeTranscript('twenty twenty six')).toBe('2026')
    expect(normalizeTranscript('four zero two')).toBe('402')
    expect(normalizeTranscript('three point five')).toBe('3.5')
    expect(normalizeTranscript('$23,500')).toBe('23500')
    expect(normalizeTranscript('23 500')).toBe('23500')
    expect(normalizeTranscript('1,234,567')).toBe('1234567')
    expect(normalizeTranscript('3,5')).toBe('3.5')
    expect(normalizeTranscript('4.8')).toBe('4.8')
    expect(normalizeTranscript('9h')).toBe('9 heures')
    expect(normalizeTranscript('23rd')).toBe('23')
    expect(normalizeTranscript('quatre-vingt-dix-sept')).toBe('97')
    expect(normalizeTranscript('deux mille vingt six')).toBe('2026')
    expect(normalizeTranscript('vingt et un')).toBe('21')
    expect(normalizeTranscript('trois virgule cinq')).toBe('3.5')
    expect(normalizeTranscript('soixante-quinze')).toBe('75')
    expect(wordErrorRate('The cat sat.', 'the dog sat')).toBeCloseTo(1 / 3)
    expect(wordErrorRate('', '')).toBe(0)
    expect(wordErrorRate('', 'hello')).toBe(1)
    expect(characterErrorRate('ab', 'ac')).toBeCloseTo(0.5)
    expect(wordErrorRate('Métis', 'metis')).toBeGreaterThan(0)
  })

  it('counts a substitution and ignores an insertion', () => {
    expect(wordConfusions('the cat', 'the dog')).toEqual([{ reference: 'cat', hypothesis: 'dog', count: 1 }])
    expect(wordConfusions('the cat', 'the cat please')).toEqual([])
  })

  it('keeps scripted references aligned, and leaves the email form as a gap', () => {
    expect(BASE_CLIPS.length).toBeGreaterThanOrEqual(24)
    for (const clip of BASE_CLIPS) {
      const distance = wordErrorRate(clip.reference, spokenText(clip))
      if (clip.reference.includes('@')) expect(distance).toBeGreaterThan(0)
      else if (distance !== 0) {
        const heard = normalizeTranscript(spokenText(clip))
        const wanted = normalizeTranscript(clip.reference)
        throw new Error(`${clip.id}\nwant ${wanted}\nhear ${heard}`)
      }
    }
  })

  it('rejects a clip that is too short, too long, or silent', () => {
    expect(() => assertDuration(4.9, 'short')).toThrow(/short/)
    expect(() => assertDuration(30.1, 'long')).toThrow(/long/)
    expect(() => assertDuration(Number.NaN, 'bad')).toThrow(/bad/)
    const quiet = new Float32Array(160)
    quiet[0] = 0.001
    expect(rms(ensureLevel(quiet))).toBeGreaterThan(0.02)
  })

  it('mixes noise at a stable level', () => {
    const speech = new Float32Array(SAMPLE_COUNT)
    for (let i = 0; i < speech.length; i += 1) speech[i] = 0.2 * Math.sin(i / 8)
    const noise = pinkNoise(speech.length, 9)
    const once = mixAtSnr(speech, noise, 10)
    const twice = mixAtSnr(speech, pinkNoise(speech.length, 9), 10)
    expect(once).toEqual(twice)
    expect(cafeBed(speech.length, 3)).toEqual(cafeBed(speech.length, 3))
    expect(pinkNoise(32, 1)).not.toEqual(pinkNoise(32, 2))
    const speechLevel = rms(speech)
    const mixedLevel = rms(once)
    expect(mixedLevel).toBeGreaterThan(speechLevel)
  })

  it('aggregates categories and an A/A spread', () => {
    const left = [
      { ...scoreClip('one two', 'one two'), id: 'a', category: 'clean-en', reference: 'one two' },
      { ...scoreClip('un deux', 'un trois'), id: 'b', category: 'clean-fr', reference: 'un deux' }
    ]
    const right = [
      { ...scoreClip('one two', 'one two'), id: 'a', category: 'clean-en', reference: 'one two' },
      { ...scoreClip('un deux', 'un deux'), id: 'b', category: 'clean-fr', reference: 'un deux' }
    ]
    const spread = aaSpread(left, right)
    expect(spread.byCategory.find((row) => row.category === 'clean-en')?.delta).toBe(0)
    expect(spread.spread).toBeGreaterThan(0)
    expect(aaSpread(left, left).spread).toBe(0)
    expect(percentile([10, 20, 30], 50)).toBe(20)
    expect(percentile([], 95)).toBeNull()
    const report = buildReport({ rows: left, model: 'parakeet', aa: aaSpread(left, left) })
    expect(report.aa?.spread).toBe(0)
    expect(formatSpread(spread)).toMatch(/A\/A spread/)
    expect(formatSpread(null)).toMatch(/not run/)
    expect(() => assertReportHasNoHome({ note: '/Users/example' }, '/Users/example')).toThrow(/home path/)
  })

  it('fails closed on a bad manifest, empty audio, and a stalled decode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'asr-bench-manifest-'))
    try {
      writeFileSync(join(dir, 'manifest.json'), '{')
      expect(() => loadManifest(dir)).toThrow(/not JSON/)
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ clips: [{ id: 'x' }] }))
      expect(() => loadManifest(dir)).toThrow(/missing/)
      await expect(
        runBench({ clips: [{ id: 'x', pcm: new Float32Array() }], transcribe: async () => '' })
      ).rejects.toThrow(/no PCM/)
      await expect(withTimeout(new Promise(() => {}), 30, 'stuck')).rejects.toThrow(/Timed out/)
      await expect(decodeOpus(join(dir, 'missing.opus'))).rejects.toThrow(/decode|ffmpeg/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('names the platform block and refuses a directory that is not a model pack', () => {
    expect(generationBlock('win32', true)).toMatch(/macOS say/)
    expect(generationBlock('linux', true)).toMatch(/committed clips/)
    expect(generationBlock('darwin', false)).toMatch(/ffmpeg/)
    expect(generationBlock('darwin', true)).toBeNull()
    expect(filesReady(here)).toBe(false)
    expect(() => resolveModelDir('/', {})).toThrow(/ASKTOTO_ASR_MODEL_DIR/)
    expect(modelLabel('/packs/sherpa-onnx-demo/1')).toBe('sherpa-onnx-demo')
  })

  it('reports diarization error for three fixture voices and an A/A spread', () => {
    const manifest = JSON.parse(
      readFileSync(join(here, '../../test-fixtures/asr-bench/manifest.json'), 'utf8')
    ) as { clips: { id: string; voice?: string }[] }
    const voices: { id: string; voice: string }[] = []
    const seen = new Set<string>()
    for (const clip of manifest.clips) {
      if (!clip.voice || seen.has(clip.voice)) continue
      seen.add(clip.voice)
      voices.push({ id: clip.id, voice: clip.voice })
      if (voices.length === 3) break
    }
    expect(voices).toHaveLength(3)
    expect(new Set(voices.map((clip) => clip.voice)).size).toBe(3)
    const embeddings = voices.map((_, index) => {
      const row = new Float32Array(voices.length)
      row[index] = 1
      return row
    })
    const clusterer = createSpeakerClusterer()
    expect(clusterLabels(embeddings)).toEqual(embeddings.map((row) => clusterer.assign(row).label))
    const rows = [{ ...scoreClip('one two', 'one two'), id: 'a', category: 'clean-en', reference: 'one two' }]
    const report = buildReport({ rows, model: 'parakeet', aa: aaSpread(rows, rows), speakers: voices })
    const der = report.diarization
    if (!der) throw new Error('missing diarization')
    expect(der.voices).toEqual(voices.map((clip) => clip.voice))
    expect(der.separatedDer).toBeNull()
    expect(der.unavailable).toBe(true)
    expect(der.collapsedDer).toBeCloseTo(2 / 3)
    expect(renderMarkdown(report)).toMatch(/Diarization unavailable/)
    expect(renderMarkdown(report)).not.toMatch(/Diarization error 0\.00%/)
    expect(() => diarizationErrorRate(['a'], ['a', 'b'])).toThrow(/aligned/)
    expect(() => fixtureDiarization([{ voice: 'only' }])).toThrow(/at least two/)
  })

  it('adds diarization to a bench run that has two fixture voices', async () => {
    const pcm = Float32Array.from([0.1, -0.1, 0.1])
    const clip = (id: string, voice: string) => ({ id, voice, category: 'clean-en', reference: 'hi', pcm })
    const { report } = await runBench({
      clips: [clip('a', 'alpha'), clip('b', 'beta')],
      transcribe: async () => 'hi'
    })
    const der = report.diarization
    if (!der) throw new Error('missing diarization')
    expect(der.voices).toEqual(['alpha', 'beta'])
    expect(der.separatedDer).toBeNull()
    expect(der.unavailable).toBe(true)
    expect(der.collapsedDer).toBeCloseTo(0.5)
    expect(renderMarkdown(report)).toMatch(/Diarization unavailable/)
    expect(renderMarkdown(report)).not.toMatch(/Diarization error 0\.00%/)
  })

  it('scores separated error from each clip PCM and refuses a zero that ignores the audio', async () => {
    const shared = Float32Array.from([0.25, -0.1, 0.25, -0.1])
    const other = Float32Array.from([0.9, 0.2, -0.4, 0.1])
    const clip = (id: string, voice: string, pcm: Float32Array) => ({
      id,
      voice,
      category: 'clean-en',
      reference: 'one two',
      pcm
    })
    const clips = [clip('a', 'alpha', shared), clip('b', 'beta', Float32Array.from(shared)), clip('c', 'gamma', other)]
    const seen: number[][] = []
    const { report } = await runBench({
      clips,
      transcribe: async () => 'one two',
      embed: async (pcm: Float32Array) => {
        seen.push(Array.from(pcm))
        return Float32Array.from(pcm)
      }
    })
    expect(seen).toEqual(clips.map((item) => Array.from(item.pcm)))
    const der = report.diarization
    if (!der) throw new Error('missing diarization')
    expect(der.unavailable).toBe(false)
    expect(der.separatedDer).not.toBe(0)
    expect(der.separatedDer).toBeCloseTo(1 / 3)
    expect(der.collapsedDer).toBeCloseTo(2 / 3)
    expect(der.aaSpread).toBe(0)
    expect(renderMarkdown(report)).toMatch(/Diarization error 33\.33%/)
    expect(renderMarkdown(report)).not.toMatch(/Diarization unavailable/)
  })

  it('marks diarization unavailable when the embedding call fails or returns nothing', async () => {
    const pcm = Float32Array.from([0.2, -0.2, 0.2])
    const clip = (id: string, voice: string) => ({ id, voice, category: 'clean-en', reference: 'hi', pcm })
    const failed = await runBench({
      clips: [clip('a', 'alpha'), clip('b', 'beta')],
      transcribe: async () => 'hi',
      embed: async () => {
        throw new Error(process.platform === 'win32' ? 'win model missing' : 'mac model missing')
      }
    })
    expect(failed.report.diarization?.separatedDer).toBeNull()
    expect(failed.report.diarization?.unavailable).toBe(true)
    expect(failed.report.diarization?.collapsedDer).toBeCloseTo(0.5)
    expect(failed.report.overall.clips).toBe(2)
    const empty = await runBench({
      clips: [clip('c', 'alpha'), clip('d', 'beta'), clip('e', 'gamma')],
      transcribe: async () => 'hi',
      embed: async () => null
    })
    expect(empty.report.diarization?.separatedDer).toBeNull()
    expect(empty.report.diarization?.unavailable).toBe(true)
    expect(empty.report.diarization?.collapsedDer).toBeCloseTo(2 / 3)
    expect(renderMarkdown(empty.report)).toMatch(/Diarization unavailable/)
    expect(renderMarkdown(empty.report)).not.toMatch(/Diarization error 0\.00%/)
  })

  it('caps a ninth orthogonal voice the same way as the live clusterer', () => {
    const wide = Array.from({ length: 9 }, (_, index) => {
      const row = new Float32Array(9)
      row[index] = 1
      return row
    })
    const clusterer = createSpeakerClusterer()
    const labels = clusterLabels(wide)
    expect(labels).toEqual(wide.map((row) => clusterer.assign(row).label))
    expect(labels.slice(0, 8)).toEqual([
      'Speaker 1',
      'Speaker 2',
      'Speaker 3',
      'Speaker 4',
      'Speaker 5',
      'Speaker 6',
      'Speaker 7',
      'Speaker 8'
    ])
    expect(labels[8]).toBe('Unknown speaker')
    expect(clusterer.size()).toBe(8)
  })

  it('calls the product decoder pieces and keeps fixtures synthetic', () => {
    const source = readFileSync(join(here, ['host-entry', 'ts'].join('.')), 'utf8')
    for (const step of ['attachParakeetHost', 'runCarefulPass', 'isSilentChunk', 'applyTermCorrector']) {
      expect(source).toContain(step)
    }
    const loader = readFileSync(join(here, 'engine.mjs'), 'utf8')
    expect(loader).toContain('package.json')
    expect(loader).not.toContain('__createRequire(import.meta.url)')
    const clips = readFileSync(join(here, 'clips.mjs'), 'utf8')
    expect(clips).not.toMatch(/gmail|outlook|linkedin|@mantu\.com/i)
    expect(source).not.toMatch(/fetch\(|http:|https:/)
    expect(benchFrenchHint('fr-fr-jargon')).toBe('fr')
    expect(benchFrenchHint('en-us-jargon')).toBeUndefined()
    expect(benchFrenchHint('mixed-en-fr')).toBeUndefined()
    expect(benchFrenchHint(undefined)).toBeUndefined()
    expect(benchFrenchHint('fr-' + 'x'.repeat(80))).toBeUndefined()
    const subset = [
      { id: 'fr-fr-jargon', category: 'jargon', smoke: false },
      { id: 'en-us-jargon', category: 'jargon', smoke: false },
      { id: 'clean-fr-1', category: 'clean-fr', smoke: true },
      { id: 'mixed-en-fr', category: 'code-switch', smoke: true }
    ]
    expect(selectClips(subset, { matches: ['jargon', 'clean-fr'] }).map((clip) => clip.id)).toEqual([
      'fr-fr-jargon',
      'en-us-jargon',
      'clean-fr-1'
    ])
    expect(selectClips(subset, { smokeOnly: true }).map((clip) => clip.id)).toEqual(['clean-fr-1', 'mixed-en-fr'])
    expect(selectClips(subset, {}).map((clip) => clip.id)).toHaveLength(4)
  })
})

describe('asr bench corpus bytes', () => {
  it('encodes the same pcm to the same opus bytes', async () => {
    const block = generationBlock(process.platform, true)
    if (block && process.platform !== 'darwin') return
    const dir = mkdtempSync(join(tmpdir(), 'asr-bench-opus-'))
    try {
      const samples = pinkNoise(SAMPLE_COUNT, 7)
      const left = join(dir, 'a.opus')
      const right = join(dir, 'b.opus')
      await encodeOpus(samples, left)
      await encodeOpus(samples, right)
      expect(readFileSync(left).equals(readFileSync(right))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('regenerates the same hashes twice', async () => {
    const block = generationBlock(process.platform, true)
    if (block && process.platform !== 'darwin') return
    const { buildCorpus } = await import('./make-corpus.mjs')
    const left = mkdtempSync(join(tmpdir(), 'asr-bench-a-'))
    const right = mkdtempSync(join(tmpdir(), 'asr-bench-b-'))
    try {
      const first = await buildCorpus(left)
      const second = await buildCorpus(right)
      expect(first.clips.map((clip: { sha256: string }) => clip.sha256)).toEqual(
        second.clips.map((clip: { sha256: string }) => clip.sha256)
      )
      expect(first.totalBytes).toBeLessThan(8 * 1024 * 1024)
      expect(first.clips.length).toBeGreaterThanOrEqual(24)
    } finally {
      rmSync(left, { recursive: true, force: true })
      rmSync(right, { recursive: true, force: true })
    }
  }, 300_000)
})
