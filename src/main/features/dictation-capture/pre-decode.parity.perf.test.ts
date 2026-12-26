/**
 * Part B parity. Skipped unless METIS_PERF_MODEL_DIR and METIS_PERF_FIXTURES are set.
 * Whole-utterance text and pause-split text must match on every dictation fixture. The shipping
 * constant stays on only when they do.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { attachParakeetHost, type ParakeetHostPort } from '../../parakeet-asr-host'
import { DICTATION_PRE_DECODE_ENABLED, createPreDecodeCursor, joinDictationSegments } from './pre-decode'

const MODEL = process.env.METIS_PERF_MODEL_DIR
const FIXTURES = process.env.METIS_PERF_FIXTURES
const RATE = 16_000
const SAY_SENTENCES = [
  'The northwind pilot asked for a status on the cedar lane rollout.',
  'Please spell the fictitious account as Northwind Cedar.',
  'A short yes from the cedar desk.',
  'Noted for the northwind ledger.'
]

class HostPort extends EventEmitter implements ParakeetHostPort {
  readonly #waiting = new Map<string, (message: Record<string, unknown>) => void>()
  postMessage(message: Record<string, unknown>): void {
    this.#waiting.get(String(message.id))?.(message)
  }
  start(): void {}
  request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `r${Math.random().toString(36).slice(2)}`
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve)
      this.emit('message', { data: { ...body, id } })
    })
  }
}

function readClip(path: string): Float32Array {
  const wav = readFileSync(path)
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) >> 1)
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < out.length; i++) out[i] = (pcm[i] as number) / 32768
  return out
}

function sayClip(sentence: string): Float32Array | null {
  if (process.platform !== 'darwin') return null
  const dir = mkdtempSync(join(tmpdir(), 'pre-decode-say-'))
  try {
    const aiff = join(dir, 'clip.aiff')
    const wav = join(dir, 'clip.wav')
    execFileSync('say', ['-o', aiff, sentence], { stdio: 'ignore' })
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav], { stdio: 'ignore' })
    return readClip(wav)
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function pausedSentences(): Float32Array | null {
  const parts: Float32Array[] = []
  for (const sentence of SAY_SENTENCES) {
    const clip = sayClip(sentence)
    if (!clip) return null
    parts.push(clip)
    parts.push(new Float32Array(Math.round(RATE * 0.7)))
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Float32Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

describe.skipIf(!MODEL || !FIXTURES)('dictation pre-decode parity', () => {
  it('matches the whole-utterance string on every dictation fixture', async () => {
    const files = {
      encoder: join(MODEL as string, 'encoder.int8.onnx'),
      decoder: join(MODEL as string, 'decoder.int8.onnx'),
      joiner: join(MODEL as string, 'joiner.int8.onnx'),
      tokens: join(MODEL as string, 'tokens.txt')
    }
    const port = new HostPort()
    attachParakeetHost(port)
    const decode = async (samples: Float32Array): Promise<string> => {
      const response = await port.request({
        type: 'transcribe',
        files,
        pcm: new Float32Array(samples).buffer,
        priority: 'dictation'
      })
      if (response.type === 'error') throw new Error(String(response.message))
      return String(response.text ?? '').trim()
    }
    const split = async (samples: Float32Array): Promise<{ text: string; cuts: number }> => {
      const cursor = createPreDecodeCursor()
      const cuts: Array<{ start: number; end: number }> = []
      const frame = 1024
      for (let at = 0; at < samples.length; at += frame) {
        const cut = cursor.note(samples.subarray(at, Math.min(samples.length, at + frame)))
        if (cut) cuts.push(cut)
      }
      const parts: string[] = []
      let from = 0
      for (const cut of cuts) {
        parts.push(await decode(samples.subarray(cut.start, cut.end)))
        from = cut.end
      }
      if (from < samples.length) parts.push(await decode(samples.subarray(from)))
      return { text: joinDictationSegments(parts), cuts: cuts.length }
    }
    const clips: Array<{ name: string; pcm: Float32Array }> = [
      'dictation-2s.wav',
      'dictation-5s.wav',
      'dictation-12s.wav'
    ].map((name) => ({ name, pcm: readClip(join(FIXTURES as string, name)) }))
    const paused = pausedSentences()
    if (paused) clips.push({ name: 'say-pauses', pcm: paused })
    const diffs: string[] = []
    const notes: string[] = []
    for (const clip of clips) {
      const whole = await decode(clip.pcm)
      const pieces = await split(clip.pcm)
      notes.push(`${clip.name} cuts=${pieces.cuts} match=${whole === pieces.text}`)
      if (whole !== pieces.text) diffs.push(`${clip.name}\nwhole: ${whole}\nsplit: ${pieces.text}`)
    }
    if (paused === null) diffs.push('say-pauses: clip was not built')
    const detail = `${notes.join('\n')}\n${diffs.join('\n---\n')}`
    if (diffs.length > 0) {
      expect(DICTATION_PRE_DECODE_ENABLED, detail).toBe(false)
    } else {
      expect(DICTATION_PRE_DECODE_ENABLED, detail).toBe(true)
    }
  }, 180_000)
})
