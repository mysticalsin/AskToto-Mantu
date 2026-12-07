import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cafeBed, ensureLevel, mixAtSnr, pinkNoise } from '../../scripts/asr-bench/audio.mjs'
import { applyAsrNoiseFront, measureNoiseBed } from './asr-noise-front'
import { vadWindowsFromPcm } from './vad'

const SR = 16_000

function corr(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let aa = 0
  let bb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  const den = Math.sqrt(aa * bb)
  return den === 0 ? 0 : dot / den
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

/** Harmonic bursts with short gaps, close to a spoken phrase and not a steady tone. */
function phrase(seconds: number): Float32Array {
  const n = Math.round(SR * seconds)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / SR
    const gap = t % 0.4 < 0.12
    const env = gap ? 0 : 0.55 + 0.45 * Math.sin(2 * Math.PI * 3 * t)
    out[i] =
      env *
      (0.5 * Math.sin(2 * Math.PI * 170 * t) +
        0.28 * Math.sin(2 * Math.PI * 340 * t) +
        0.14 * Math.sin(2 * Math.PI * 510 * t))
  }
  return ensureLevel(out)
}

function gapRms(mixed: Float32Array, clean: Float32Array): number {
  let sum = 0
  let n = 0
  const frame = 320
  for (let i = 0; i + frame <= mixed.length; i += frame) {
    let cleanSq = 0
    for (let j = 0; j < frame; j++) cleanSq += clean[i + j] * clean[i + j]
    if (Math.sqrt(cleanSq / frame) > 0.02) continue
    for (let j = 0; j < frame; j++) sum += mixed[i + j] * mixed[i + j]
    n += frame
  }
  return n === 0 ? 0 : Math.sqrt(sum / n)
}

/** 16 kHz mono little-endian Float32, written once from the opus clips. This file only reads those bytes. */
function readBenchPcm(file: string): Float32Array {
  const buf = readFileSync(file)
  if (buf.length === 0 || buf.length % 4 !== 0) {
    throw new Error(`Could not read ${file.split(/[/\\]/).pop() || 'clip'}.`)
  }
  const samples = new Float32Array(buf.length / 4)
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readFloatLE(i * 4)
  return samples
}

const BENCH_CATEGORIES = [
  'clean-en',
  'clean-fr',
  'fast',
  'jargon',
  'numbers-dates',
  'emails-acronyms',
  'code-switch',
  'noise-cafe-0',
  'noise-cafe-10',
  'noise-pink-0',
  'noise-pink-10'
]

function frontProblems(clipId: string, category: string, pcm: Float32Array): string[] {
  const problems: string[] = []
  const bed = measureNoiseBed(pcm)
  const gated = applyAsrNoiseFront(pcm)
  const windows = vadWindowsFromPcm(pcm, SR, { maxWindowSec: 10 })
  const armed = windows.filter((window) => measureNoiseBed(pcm.slice(window.start, window.end)).enabled)
  if (!category.startsWith('noise-')) {
    if (gated !== pcm || bed.enabled || armed.length > 0) problems.push(`${clipId} armed`)
  } else if (category === 'noise-pink-0') {
    const slices = windows
      .filter((window) => window.end - window.start >= SR * 2)
      .map((window) => pcm.slice(window.start, window.end))
    if (slices.length === 0) problems.push(`${clipId} no long window`)
    if (slices.some((slice) => !measureNoiseBed(slice).enabled)) problems.push(`${clipId} window off`)
    if (slices.some((slice) => applyAsrNoiseFront(slice) === slice)) problems.push(`${clipId} stayed raw`)
  } else if (category.endsWith('-10')) {
    if (armed.length > 0) problems.push(`${clipId} mild window armed`)
  } else if (gated !== pcm && rms(gated) < rms(pcm) * 0.45) {
    problems.push(`${clipId} over-cut`)
  }
  return problems
}

describe('asr noise front end', () => {
  it('returns the same buffer for clean speech, a steady tone, quiet noise, and short audio', () => {
    const clean = phrase(2)
    expect(applyAsrNoiseFront(clean)).toBe(clean)
    const tone = new Float32Array(SR * 3)
    for (let i = 0; i < tone.length; i++) tone[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / SR)
    expect(applyAsrNoiseFront(tone)).toBe(tone)
    const constant = new Float32Array(SR * 3).fill(0.2)
    expect(applyAsrNoiseFront(constant)).toBe(constant)
    const room = pinkNoise(SR * 2, 11)
    for (let i = 0; i < room.length; i++) room[i] *= 0.004
    expect(applyAsrNoiseFront(room)).toBe(room)
    const blink = new Float32Array([0.2, -0.1, 0.05])
    expect(applyAsrNoiseFront(blink)).toBe(blink)
    const empty = new Float32Array()
    expect(applyAsrNoiseFront(empty)).toBe(empty)
    const zeros = new Float32Array(SR)
    expect(applyAsrNoiseFront(zeros)).toBe(zeros)
  })

  it('rejects a non-float buffer and non-finite samples without echoing sample values', () => {
    expect(() => applyAsrNoiseFront([] as unknown as Float32Array)).toThrow(TypeError)
    const bad = new Float32Array(SR)
    bad[10] = Number.NaN
    expect(() => applyAsrNoiseFront(bad)).toThrow(/finite/)
    bad[10] = Number.POSITIVE_INFINITY
    expect(() => applyAsrNoiseFront(bad)).toThrow(/finite/)
  })

  it('attenuates a loud pink bed, keeps the phrase, and does not touch the input', () => {
    const clean = phrase(2.4)
    const mixed = mixAtSnr(clean, pinkNoise(clean.length, 5), 0)
    const before = Float32Array.from(mixed)
    const out = applyAsrNoiseFront(mixed)
    expect(mixed).toEqual(before)
    expect(out).not.toBe(mixed)
    expect(out.length).toBe(mixed.length)
    expect(corr(out, clean)).toBeGreaterThan(corr(mixed, clean) + 0.05)
    expect(gapRms(out, clean)).toBeLessThan(gapRms(mixed, clean) * 0.63)
    for (const sample of out) expect(Number.isFinite(sample)).toBe(true)
    expect(rms(out)).toBeGreaterThan(rms(clean) * 0.35)
  })

  it('does not pull a mild 10 dB bed or a café mix below the clean phrase', () => {
    const clean = phrase(2.4)
    const mild = mixAtSnr(clean, pinkNoise(clean.length, 6), 10)
    const mildOut = applyAsrNoiseFront(mild)
    expect(corr(mildOut, clean)).toBeGreaterThanOrEqual(corr(mild, clean) - 0.02)
    const cafe = mixAtSnr(clean, cafeBed(clean.length, 8), 0)
    const cafeOut = applyAsrNoiseFront(cafe)
    expect(corr(cafeOut, clean)).toBeGreaterThanOrEqual(corr(cafe, clean) - 0.02)
  })

  it('is deterministic and keeps no state between calls', () => {
    const clean = phrase(1.6)
    const mixed = mixAtSnr(clean, pinkNoise(clean.length, 3), 0)
    const first = applyAsrNoiseFront(mixed)
    const copy = Float32Array.from(first)
    const other = mixAtSnr(phrase(1.2), pinkNoise(SR * 2, 9), 0)
    applyAsrNoiseFront(other)
    const second = applyAsrNoiseFront(mixed)
    expect(first).toEqual(copy)
    expect(second).toEqual(first)
  })

  it('reconstructs an unaligned loud window without amplifying the Hann edges', () => {
    const clean = phrase(2.4)
    const extra = new Float32Array(clean.length + 100)
    extra.set(clean)
    const mixed = mixAtSnr(extra, pinkNoise(extra.length, 7), 0)
    const out = applyAsrNoiseFront(mixed)
    expect(out).not.toBe(mixed)
    expect(out.length).toBe(mixed.length)
    for (const sample of out) {
      expect(Number.isFinite(sample)).toBe(true)
      expect(Math.abs(sample)).toBeLessThanOrEqual(1.5)
    }
    const heard = out.subarray(0, clean.length)
    const noisy = mixed.subarray(0, clean.length)
    expect(corr(heard, clean)).toBeGreaterThan(corr(noisy, clean))
  })

  it('spends well under a dictation budget on five seconds of audio', () => {
    const clean = phrase(5)
    const mixed = mixAtSnr(clean, pinkNoise(clean.length, 4), 0)
    applyAsrNoiseFront(clean)
    applyAsrNoiseFront(mixed)
    const t0 = performance.now()
    expect(applyAsrNoiseFront(clean)).toBe(clean)
    const cleanMs = performance.now() - t0
    const t1 = performance.now()
    applyAsrNoiseFront(mixed)
    const noisyMs = performance.now() - t1
    expect(cleanMs).toBeLessThan(25)
    expect(noisyMs).toBeLessThan(200)
  })

  it('rejects a PCM file that is empty or not a whole number of samples', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asr-pcm-'))
    try {
      const empty = join(dir, 'empty.f32')
      writeFileSync(empty, Buffer.alloc(0))
      expect(() => readBenchPcm(empty)).toThrow(/Could not read empty\.f32/)
      const odd = join(dir, 'odd.f32')
      writeFileSync(odd, Buffer.from([1, 2, 3]))
      expect(() => readBenchPcm(odd)).toThrow(/Could not read odd\.f32/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails a noise-pink-0 clip when every careful window is shorter than 2 s', () => {
    const pcm = new Float32Array(SR)
    expect(frontProblems('short-pink', 'noise-pink-0', pcm)).toContain('short-pink no long window')
  })

  it('arms only on the loud pink bench clips and leaves every clean clip unchanged', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '../../test-fixtures/asr-bench')
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
      clips: Array<{ id: string; file: string; category: string }>
    }
    expect(manifest.clips.length).toBeGreaterThan(14)
    const categories = new Set(manifest.clips.map((clip) => clip.category))
    for (const category of BENCH_CATEGORIES) expect(categories.has(category), category).toBe(true)
    const lines: string[] = []
    const problems: string[] = []
    for (const clip of manifest.clips) {
      const pcm = readBenchPcm(join(root, 'pcm', `${clip.id}.f32`))
      const bed = measureNoiseBed(pcm)
      lines.push(
        `${clip.id} ${clip.category} enabled=${bed.enabled}` +
          ` floor=${bed.floorRms.toFixed(4)} spread=${bed.spread.toFixed(3)}`
      )
      problems.push(...frontProblems(clip.id, clip.category, pcm))
    }
    expect(problems, lines.join('\n')).toEqual([])
  }, 120_000)
})
