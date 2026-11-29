import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runDictationPipeline } from '../dictation/dictation-pipeline'
import {
  HANDY_PARAKEET_MODEL_ID,
  parseHandyTranscript,
  pcm16Wav,
  resolveHandyDictation,
  transcribeDictationWithHandy
} from './handy-dictation'

describe('Handy dictation launch', () => {
  it('stays off until a binary is named and present', () => {
    expect(resolveHandyDictation({ PATH: '' })).toBeNull()
    expect(resolveHandyDictation({ METIS_HANDY_BIN: '/missing/handy', PATH: '' })).toBeNull()
    expect(HANDY_PARAKEET_MODEL_ID).toContain('parakeet-tdt-0.6b-v3')
  })

  it('reads the text field from Handy’s JSON and ignores the log in front of it', () => {
    expect(parseHandyTranscript('not json')).toBeNull()
    expect(parseHandyTranscript('info\n{"text":"Ask not what your country can do for you."}\n')).toBe(
      'Ask not what your country can do for you.'
    )
  })

  it('writes the 16 kHz mono PCM Handy accepts', () => {
    const wav = pcm16Wav(new Float32Array([0, 1, -1]))
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(wav.readUInt32LE(24)).toBe(16_000)
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.readInt16LE(44)).toBe(0)
    expect(wav.readInt16LE(46)).toBe(32767)
    expect(wav.readInt16LE(48)).toBe(-32768)
  })
})

const fixture = '/tmp/en-16k.f32'
const binary = process.env.METIS_HANDY_BIN
const live = Boolean(binary && existsSync(binary) && existsSync(fixture))

describe.skipIf(!live)('Handy transcribes a Métis dictation', () => {
  it('turns the English fixture into words the dictation pipeline can type', async () => {
    if (process.env.METIS_HANDY_XAUTH) process.env.XAUTHORITY = process.env.METIS_HANDY_XAUTH
    const bytes = readFileSync(fixture)
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    const text = await transcribeDictationWithHandy(samples)
    expect(text).toMatch(/Ask not what your country can do for you/i)
    const piped = runDictationPipeline(text)
    expect(piped.kind).toBe('text')
    if (piped.kind === 'text') expect(piped.text).toMatch(/country/i)
  }, 60_000)
})
