import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMPOSITION_NAMES,
  FIXTURE_SENTENCES,
  buildFixtures,
  readWavPcm16,
  validateFixtureManifest
} from './build-fixtures.mjs'

function clip(seconds: number, amplitude: number): Float32Array {
  return new Float32Array(Math.round(16_000 * seconds)).fill(amplitude)
}

function sha256(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

interface SpeechSpan {
  channel: string
  onsetSec: number
  offsetSec: number
}

function loadManifest(dir: string): {
  sampleRate: number
  speechSource: string
  files: Array<{ name: string; sha256: string; bytes: number; speech: SpeechSpan[] }>
} {
  return JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8')) as never
}

describe('speech fixture manifest', () => {
  it('writes onsets and a sha256 that matches each file, with no machine path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-'))
    try {
      await buildFixtures(dir, { speechClips: [clip(1, 0.15)], runSay: false, smokeDir: null })
      const manifest = loadManifest(dir)
      const text = readFileSync(join(dir, 'fixtures.json'), 'utf8')
      expect(manifest.sampleRate).toBe(16_000)
      expect(manifest.speechSource).toBe('injected')
      expect(text).not.toContain(dir)
      expect(text).not.toContain('/Users/')
      expect(text).not.toContain('tony')
      const names = manifest.files.map((file) => file.name)
      for (const name of ['silence.wav', 'tone-1k.wav', 'white.wav', 'pink.wav', ...COMPOSITION_NAMES]) {
        expect(names).toContain(name)
      }
      for (const file of manifest.files) {
        expect(file.name).not.toMatch(/[/\\]|[A-Za-z]:/)
        const wavPath = join(dir, file.name)
        expect(sha256(wavPath)).toBe(file.sha256)
        expect(statSync(wavPath).size).toBe(file.bytes)
        const pcm = readWavPcm16(wavPath)
        expect(pcm.sampleRate).toBe(16_000)
        expect(pcm.samples.length).toBe((file.bytes - 44) / 2)
      }
      expect(validateFixtureManifest(dir)).toEqual({ ok: true, errors: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('places turns, the monologue cap, short replies, dictation lengths and a 10 dB bed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-shape-'))
    try {
      await buildFixtures(dir, { speechClips: [clip(1, 0.2)], runSay: false, smokeDir: null })
      const manifest = loadManifest(dir)
      const byName = new Map(manifest.files.map((file) => [file.name, file]))
      const turns = byName.get('turns-2ch.wav')
      expect(turns?.speech).toHaveLength(6)
      expect(turns?.speech.map((span) => span.channel)).toEqual(['you', 'them', 'you', 'them', 'you', 'them'])
      const gaps = [0.3, 0.8, 1.5]
      for (let i = 1; i < (turns?.speech.length ?? 0); i++) {
        const gap = turns!.speech[i]!.onsetSec - turns!.speech[i - 1]!.offsetSec
        expect(gap).toBeCloseTo(gaps[(i - 1) % 3]!, 4)
      }
      const mono = byName.get('monologue-20s.wav')
      expect(mono?.speech).toHaveLength(1)
      expect(mono!.speech[0]!.offsetSec - mono!.speech[0]!.onsetSec).toBeCloseTo(20, 4)
      const replies = byName.get('short-replies.wav')
      expect(replies?.speech.map((span) => Number((span.offsetSec - span.onsetSec).toFixed(4)))).toEqual([
        0.2, 0.3, 0.4, 0.5
      ])
      for (const [name, seconds] of [
        ['dictation-2s.wav', 2],
        ['dictation-5s.wav', 5],
        ['dictation-12s.wav', 12]
      ] as const) {
        const file = byName.get(name)
        expect(file?.speech).toHaveLength(1)
        expect(file!.speech[0]!.onsetSec).toBe(0)
        expect(file!.speech[0]!.offsetSec).toBeCloseTo(seconds, 4)
        expect(readWavPcm16(join(dir, name)).samples.length).toBe(16_000 * seconds)
      }
      const noisy = byName.get('noisy-bed.wav')
      expect(noisy!.speech[0]!.onsetSec).toBeCloseTo(0.5, 4)
      const pcm = readWavPcm16(join(dir, 'noisy-bed.wav')).samples
      const noise = pcm.subarray(0, 8_000)
      const mixed = pcm.subarray(8_000, 16_000)
      const power = (samples: Float32Array): number => {
        let sum = 0
        for (const sample of samples) sum += sample * sample
        return sum / samples.length
      }
      const noisePower = power(noise)
      const speechPower = power(mixed) - noisePower
      expect(10 * Math.log10(speechPower / noisePower)).toBeCloseTo(10, 0)
      const silence = readWavPcm16(join(dir, 'silence.wav')).samples
      expect(silence.length).toBe(16_000)
      expect(silence.every((sample) => sample === 0)).toBe(true)
      const tone = readWavPcm16(join(dir, 'tone-1k.wav')).samples
      let crossings = 0
      for (let i = 1; i < tone.length; i++) if (tone[i - 1]! < 0 && tone[i]! >= 0) crossings += 1
      expect(crossings).toBeGreaterThan(990)
      expect(crossings).toBeLessThan(1010)
      const white = readWavPcm16(join(dir, 'white.wav')).samples
      const pink = readWavPcm16(join(dir, 'pink.wav')).samples
      expect(white.some((sample) => sample !== 0)).toBe(true)
      expect(pink.some((sample) => sample !== white[0])).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is deterministic for the same injected clips', async () => {
    const first = mkdtempSync(join(tmpdir(), 'speech-fixtures-a-'))
    const second = mkdtempSync(join(tmpdir(), 'speech-fixtures-b-'))
    try {
      const options = { speechClips: [clip(0.5, 0.12), clip(0.8, -0.08)], runSay: false, smokeDir: null }
      await buildFixtures(first, options)
      await buildFixtures(second, options)
      expect(loadManifest(first).files.map((file) => file.sha256)).toEqual(
        loadManifest(second).files.map((file) => file.sha256)
      )
    } finally {
      rmSync(first, { recursive: true, force: true })
      rmSync(second, { recursive: true, force: true })
    }
  })

  it('uses only the fixed fictitious sentences when say is injected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-say-'))
    const seen: string[] = []
    try {
      await buildFixtures(dir, {
        runSay: true,
        smokeDir: null,
        say: async (sentence: string) => {
          seen.push(sentence)
          return clip(0.4, 0.11)
        }
      })
      expect(seen.length).toBeGreaterThan(0)
      for (const sentence of seen) {
        expect(FIXTURE_SENTENCES).toContain(sentence)
        expect(sentence).not.toMatch(/@/)
        expect(sentence).not.toMatch(/\d{3}/)
      }
      expect(loadManifest(dir).speechSource).toBe('say')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('builds generated speech when say and the smoke clips are absent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-gen-'))
    try {
      await buildFixtures(dir, { runSay: true, smokeDir: null, say: async () => null })
      const manifest = loadManifest(dir)
      expect(manifest.speechSource).toBe('generated')
      expect(validateFixtureManifest(dir).ok).toBe(true)
      const turns = manifest.files.find((file) => file.name === 'turns-2ch.wav')
      expect(turns?.speech.length).toBe(6)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a user-folder output, a relative path, and a smoke dir outside the repo', async () => {
    const blocked = join(tmpdir(), 'speech-refusal', 'CloudStorage', 'out')
    const injected = { speechClips: [clip(0.2, 0.1)], runSay: false, smokeDir: null }
    await expect(buildFixtures(blocked, injected)).rejects.toThrow(/refus/i)
    expect(existsSync(blocked)).toBe(false)
    await expect(buildFixtures('relative-speech-out', injected)).rejects.toThrow(/absolute/i)
    const outside = mkdtempSync(join(tmpdir(), 'speech-smoke-outside-'))
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-outside-'))
    try {
      writeFileSync(join(outside, 'en.wav'), Buffer.alloc(44))
      await expect(buildFixtures(dir, { runSay: false, smokeDir: outside })).rejects.toThrow(/refus/i)
      expect(existsSync(join(dir, 'fixtures.json'))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a sha mismatch and missing onsets without rewriting the manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-bad-'))
    try {
      await buildFixtures(dir, { speechClips: [clip(0.3, 0.1)], runSay: false, smokeDir: null })
      const manifestPath = join(dir, 'fixtures.json')
      const before = readFileSync(manifestPath)
      const wavPath = join(dir, 'turns-2ch.wav')
      const wav = readFileSync(wavPath)
      wav[44] = wav[44]! ^ 0xff
      writeFileSync(wavPath, wav)
      const mismatched = validateFixtureManifest(dir)
      expect(mismatched.ok).toBe(false)
      expect(mismatched.errors.some((error) => /sha256/i.test(error))).toBe(true)
      expect(readFileSync(manifestPath).equals(before)).toBe(true)
      writeFileSync(wavPath, readFileSync(wavPath))
      const parsed = loadManifest(dir)
      const turns = parsed.files.find((file) => file.name === 'turns-2ch.wav')
      if (!turns) throw new Error('missing turns fixture')
      turns.speech = []
      turns.sha256 = sha256(wavPath)
      turns.bytes = statSync(wavPath).size
      writeFileSync(manifestPath, JSON.stringify(parsed))
      const missing = validateFixtureManifest(dir)
      expect(missing.ok).toBe(false)
      expect(missing.errors.some((error) => /onset/i.test(error))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a truncated or non-mono wav instead of guessing samples', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-wav-bad-'))
    try {
      const truncated = join(dir, 'short.wav')
      writeFileSync(truncated, Buffer.alloc(10))
      expect(() => readWavPcm16(truncated)).toThrow(/wav/i)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the command writes a manifest when say and smoke are skipped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'speech-fixtures-cli-'))
    try {
      execFileSync(process.execPath, ['scripts/perf/speech/build-fixtures.mjs', dir], {
        cwd: join(import.meta.dirname, '..', '..', '..'),
        env: { ...process.env, SPEECH_FIXTURES_SKIP_SAY: '1', SPEECH_FIXTURES_SKIP_SMOKE: '1' },
        encoding: 'utf8'
      })
      expect(validateFixtureManifest(dir).ok).toBe(true)
      expect(loadManifest(dir).speechSource).toBe('generated')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
