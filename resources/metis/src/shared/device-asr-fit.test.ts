import { describe, expect, it } from 'vitest'
import { asrExperience, asrRealTimeFactor, asrWordAccuracy, verifyDeviceAsrFit } from './device-asr-fit'

describe('asrRealTimeFactor', () => {
  it('is elapsed seconds divided by audio seconds', () => {
    expect(asrRealTimeFactor(4, 2000)).toBe(0.5)
    expect(asrRealTimeFactor(6, 6000)).toBe(1)
    expect(asrRealTimeFactor(6, 9000)).toBe(1.5)
  })

  it('rejects a sample that cannot be timed', () => {
    expect(asrRealTimeFactor(0, 1000)).toBeNull()
    expect(asrRealTimeFactor(-1, 1000)).toBeNull()
    expect(asrRealTimeFactor(Number.NaN, 1000)).toBeNull()
    expect(asrRealTimeFactor(4, -1)).toBeNull()
    expect(asrRealTimeFactor(4, Number.NaN)).toBeNull()
  })
})

describe('asrExperience', () => {
  it('treats half-speed as comfortable and anything past the window as late', () => {
    expect(asrExperience(null)).toBe('unmeasured')
    expect(asrExperience(0.5)).toBe('live')
    expect(asrExperience(0.51)).toBe('keeping-up')
    expect(asrExperience(1)).toBe('keeping-up')
    expect(asrExperience(1.01)).toBe('falling-behind')
  })
})

describe('asrWordAccuracy', () => {
  it('counts reference words that the hypothesis contains', () => {
    expect(asrWordAccuracy('the yellow lamps', 'the yellow lamps would light')).toBe(0.6)
    expect(asrWordAccuracy('The Yellow Lamps!', 'the yellow lamps')).toBe(1)
    expect(asrWordAccuracy('nothing', '')).toBe(0)
  })
})

describe('verifyDeviceAsrFit', () => {
  it('treats a single engine that keeps up as the quality fit', () => {
    const fit = verifyDeviceAsrFit({
      language: 'English',
      probes: [{ engine: 'parakeet', audioSeconds: 3.845, elapsedMs: 126, wordAccuracy: 1 }]
    })
    expect(fit).toMatchObject({ recommended: 'parakeet', experience: 'live', reason: 'quality', cloudAlternative: null })
  })

  it('keeps Parakeet when this machine has not been measured', () => {
    expect(verifyDeviceAsrFit({ language: 'auto' })).toMatchObject({
      recommended: 'parakeet',
      experience: 'unmeasured',
      reason: 'default',
      cloudAlternative: null
    })
  })

  it('sends a language Parakeet cannot cover to Whisper', () => {
    const fit = verifyDeviceAsrFit({
      language: 'Japanese',
      probes: [{ engine: 'parakeet', audioSeconds: 4, elapsedMs: 500, wordAccuracy: 1 }]
    })
    expect(fit.recommended).toBe('whisper')
    expect(fit.reason).toBe('language')
    expect(fit.candidates.find((candidate) => candidate.engine === 'parakeet')).toMatchObject({
      eligible: false,
      ineligibleReason: 'language'
    })
  })

  it('picks the more accurate engine when both keep up', () => {
    const fit = verifyDeviceAsrFit({
      language: 'English',
      probes: [
        { engine: 'parakeet', audioSeconds: 4, elapsedMs: 1000, wordAccuracy: 0.95 },
        { engine: 'whisper', audioSeconds: 4, elapsedMs: 800, wordAccuracy: 0.7 }
      ]
    })
    expect(fit.recommended).toBe('parakeet')
    expect(fit.reason).toBe('accuracy')
    expect(fit.experience).toBe('live')
  })

  it('picks the faster engine when accuracy is the same', () => {
    const fit = verifyDeviceAsrFit({
      language: 'English',
      probes: [
        { engine: 'parakeet', audioSeconds: 4, elapsedMs: 3000, wordAccuracy: 0.9 },
        { engine: 'whisper', audioSeconds: 4, elapsedMs: 1000, wordAccuracy: 0.9 }
      ]
    })
    expect(fit.recommended).toBe('whisper')
    expect(fit.reason).toBe('speed')
    expect(fit.experience).toBe('live')
  })

  it('does not keep a late engine when another one stays inside the window', () => {
    const fit = verifyDeviceAsrFit({
      language: 'English',
      probes: [
        { engine: 'parakeet', audioSeconds: 4, elapsedMs: 8000, wordAccuracy: 0.99 },
        { engine: 'whisper', audioSeconds: 4, elapsedMs: 3000, wordAccuracy: 0.8 }
      ]
    })
    expect(fit.recommended).toBe('whisper')
    expect(fit.cloudAlternative).toBeNull()
  })

  it('names Deepgram Nova-3 only when the measured on-device engine falls behind and a broker exists', () => {
    const late = verifyDeviceAsrFit({
      language: 'English',
      brokerAvailable: true,
      probes: [{ engine: 'parakeet', audioSeconds: 4, elapsedMs: 8000, wordAccuracy: 0.9 }]
    })
    expect(late).toMatchObject({
      recommended: 'parakeet',
      experience: 'falling-behind',
      reason: 'quality',
      cloudAlternative: 'deepgram-nova3'
    })
    expect(verifyDeviceAsrFit({
      language: 'English',
      probes: [{ engine: 'parakeet', audioSeconds: 4, elapsedMs: 8000 }]
    }).cloudAlternative).toBeNull()
  })
})
