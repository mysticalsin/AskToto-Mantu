import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  COHERE_SUPPORTED_LANGUAGES,
  cohereIsoLanguageCode,
  evaluateCohereHardware,
  type CohereDeviceHardwareSpecs
} from '@shared/cohere-device-tier'
import { evaluateVoxtralHardware, selectHardwareSpeechProfile } from '@shared/speech-hardware-tier'
import { recommendWhisperDeviceTier, type WhisperDeviceTierId } from '@shared/whisper-device-tier'
import { commandSpeechAvailability } from '../voice/voice-availability'

const GIB = 1024 ** 3
const COHERE_LANG_SET: ReadonlySet<string> = new Set(COHERE_SUPPORTED_LANGUAGES)
const WHISPER_RANK: Readonly<Record<WhisperDeviceTierId, number>> = {
  'whisper-base': 1,
  'whisper-small': 2,
  'whisper-turbo': 3
}

const baseSpecsArb: fc.Arbitrary<CohereDeviceHardwareSpecs> = fc
  .record({
    totalRamGB: fc.double({ min: 1, max: 64, noNaN: true }),
    availFrac: fc.double({ min: 0.05, max: 1, noNaN: true }),
    cpuCores: fc.integer({ min: 1, max: 32 }),
    arch: fc.constantFrom('arm64', 'x64'),
    platform: fc.constantFrom('darwin', 'win32', 'linux'),
    freeDiskGB: fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: null })
  })
  .map(({ totalRamGB, availFrac, cpuCores, arch, platform, freeDiskGB }) => {
    const totalMemoryBytes = Math.round(totalRamGB * GIB)
    return {
      totalMemoryBytes,
      availableMemoryBytes: Math.round(totalMemoryBytes * availFrac),
      cpuCores,
      arch,
      platform,
      freeDiskBytes: freeDiskGB === null ? null : Math.round(freeDiskGB * GIB)
    }
  })

describe('speech hardware tiering, Cohere locale, and voice availability invariants (fast-check)', () => {
  it('hardware selection is monotonic: more RAM, available RAM, CPU, and disk never degrades tier or eligibility', () => {
    fc.assert(
      fc.property(
        baseSpecsArb,
        fc.double({ min: 0, max: 64, noNaN: true }),
        fc.double({ min: 0, max: 32, noNaN: true }),
        fc.integer({ min: 0, max: 32 }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        (lo, addTotalGB, addAvailGB, addCores, addDiskGB) => {
          const hi: CohereDeviceHardwareSpecs = {
            ...lo,
            totalMemoryBytes: lo.totalMemoryBytes + Math.round(addTotalGB * GIB),
            availableMemoryBytes: lo.availableMemoryBytes + Math.round(addAvailGB * GIB),
            cpuCores: lo.cpuCores + addCores,
            freeDiskBytes:
              lo.freeDiskBytes === null || lo.freeDiskBytes === undefined
                ? null
                : lo.freeDiskBytes + Math.round(addDiskGB * GIB)
          }

          const profileLo = selectHardwareSpeechProfile(lo)
          const profileHi = selectHardwareSpeechProfile(hi)
          expect(profileHi.qualityRank).toBeGreaterThanOrEqual(profileLo.qualityRank)

          const whisperLo = recommendWhisperDeviceTier(lo)
          const whisperHi = recommendWhisperDeviceTier(hi)
          expect(WHISPER_RANK[whisperHi.tierId]).toBeGreaterThanOrEqual(WHISPER_RANK[whisperLo.tierId])

          const cohereLo = evaluateCohereHardware(lo)
          const cohereHi = evaluateCohereHardware(hi)
          if (cohereLo.eligible) expect(cohereHi.eligible).toBe(true)
          if (cohereLo.eligibleForRuntime) expect(cohereHi.eligibleForRuntime).toBe(true)
          if (cohereLo.recommended) expect(cohereHi.recommended).toBe(true)
          expect(cohereHi.threads).toBeGreaterThanOrEqual(cohereLo.threads)

          const voxLo = evaluateVoxtralHardware(lo)
          const voxHi = evaluateVoxtralHardware(hi)
          if (voxLo.eligible) expect(voxHi.eligible).toBe(true)
        }
      ),
      { numRuns: 500 }
    )
  })

  it('cohereIsoLanguageCode always returns a valid member of COHERE_SUPPORTED_LANGUAGES', () => {
    const langInputArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.constant(''),
      fc.constant('auto'),
      fc.constantFrom(...COHERE_SUPPORTED_LANGUAGES),
      fc.constantFrom(
        'en-US',
        'fr_CA',
        'de-CH',
        'es-MX',
        'pt-BR',
        'zh-Hans',
        'French',
        'English',
        'Cantonese',
        'Hindi',
        'Swedish',
        'Klingon',
        '   FR-fr  '
      ),
      fc.string({ minLength: 0, maxLength: 32 }),
      fc.unicodeString({ minLength: 0, maxLength: 24 })
    )

    fc.assert(
      fc.property(langInputArb, langInputArb, (setting, fallback) => {
        const code = cohereIsoLanguageCode(setting, fallback)
        expect(typeof code).toBe('string')
        expect(code.length).toBeGreaterThan(0)
        expect(COHERE_LANG_SET.has(code)).toBe(true)
      }),
      { numRuns: 500 }
    )
  })

  it('commandSpeechAvailability always fails closed on auth/policy and succeeds when Cohere is ready', () => {
    const engineArb = fc.oneof(
      fc.constantFrom('parakeet', 'whisper', 'apple', 'cohere', 'unknown'),
      fc.string({ minLength: 0, maxLength: 16 })
    )
    const backupArb = fc.constantFrom<'ready' | 'downloading' | 'unavailable' | 'not-applicable' | undefined>(
      'ready',
      'downloading',
      'unavailable',
      'not-applicable',
      undefined
    )

    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        engineArb,
        fc.boolean(),
        backupArb,
        fc.option(fc.boolean(), { nil: undefined }),
        (authenticated, localSpeechAllowed, asrEngine, parakeetPresent, parakeetBackup, coherePresent) => {
          const res = commandSpeechAvailability({
            authenticated,
            localSpeechAllowed,
            asrEngine,
            parakeetPresent,
            parakeetBackup,
            coherePresent
          })

          if (!authenticated) {
            expect(res).toEqual({ ok: false, reason: 'unauthorized' })
            return
          }
          if (!localSpeechAllowed) {
            expect(res).toEqual({ ok: false, reason: 'policy_blocked' })
            return
          }
          if (asrEngine === 'cohere' && coherePresent === true) {
            expect(res).toEqual({ ok: true })
          }
        }
      ),
      { numRuns: 500 }
    )
  })
})
