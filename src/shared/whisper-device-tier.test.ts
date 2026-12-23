import { describe, expect, it } from 'vitest'
import { LANGUAGE_NAMES } from './lang-id'
import {
  WHISPER_DEVICE_TIERS,
  WHISPER_TIER_PRIORITY,
  formatWhisperTierSize,
  recommendWhisperDeviceTier,
  whisperIsoLanguageCode,
  whisperTierFileUrl
} from './whisper-device-tier'

const GIB = 1024 ** 3

describe('WHISPER_DEVICE_TIERS manifest', () => {
  it('pins every tier to a 40-char HuggingFace commit SHA, positive bytes, and 64-hex SHA-256', () => {
    expect(WHISPER_TIER_PRIORITY).toEqual(['whisper-turbo', 'whisper-small', 'whisper-base'])
    for (const tierId of WHISPER_TIER_PRIORITY) {
      const spec = WHISPER_DEVICE_TIERS[tierId]
      expect(spec.id).toBe(tierId)
      expect(spec.revision).toMatch(/^[0-9a-f]{40}$/)
      expect(spec.files).toHaveLength(3)
      let sum = 0
      for (const file of spec.files) {
        expect(file.bytes).toBeGreaterThan(0)
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        const url = whisperTierFileUrl(spec, file)
        expect(url).toBe(`https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${file.filename}`)
        sum += file.bytes
      }
      expect(spec.totalBytes).toBe(sum)
    }
    expect(WHISPER_DEVICE_TIERS['whisper-base'].totalBytes).toBe(160_609_290)
    expect(WHISPER_DEVICE_TIERS['whisper-small'].totalBytes).toBe(375_485_327)
    expect(WHISPER_DEVICE_TIERS['whisper-turbo'].totalBytes).toBe(1_036_613_791)
  })

  it('formats tier byte sizes concisely for UI display', () => {
    expect(formatWhisperTierSize(160_609_290)).toBe('161 MB')
    expect(formatWhisperTierSize(375_485_327)).toBe('375 MB')
    expect(formatWhisperTierSize(1_036_613_791)).toBe('1.04 GB')
  })
})

describe('recommendWhisperDeviceTier', () => {
  it('selects whisper-turbo on 16+ GB / 6+ core machines with sufficient RAM and disk', () => {
    const rec = recommendWhisperDeviceTier({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 14 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 80 * GIB
    })
    expect(rec.tierId).toBe('whisper-turbo')
    expect(rec.ramGB).toBe(32)
    expect(rec.cpuCores).toBe(10)
  })

  it('selects whisper-turbo at exact boundary (>= 16 GB, 6 cores, 4 GB avail, 2 GB disk)', () => {
    const rec = recommendWhisperDeviceTier({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 4 * GIB,
      cpuCores: 6,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 2 * GIB
    })
    expect(rec.tierId).toBe('whisper-turbo')
  })

  it('downgrades to whisper-small when 16 GB machine has fewer than 6 cores or tight disk', () => {
    const lowCores = recommendWhisperDeviceTier({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 6 * GIB,
      cpuCores: 5,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 20 * GIB
    })
    expect(lowCores.tierId).toBe('whisper-small')

    const lowDisk = recommendWhisperDeviceTier({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 6 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 1.5 * GIB
    })
    expect(lowDisk.tierId).toBe('whisper-small')
  })

  it('keeps Whisper Small off a PC with fewer than 5 cores', () => {
    const rec = recommendWhisperDeviceTier({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 16 * GIB,
      cpuCores: 2,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 40 * GIB
    })
    expect(rec.tierId).toBe('whisper-base')
  })

  it('selects whisper-small on 12 GB laptops with >= 2.5 GB available RAM', () => {
    const rec = recommendWhisperDeviceTier({
      totalMemoryBytes: 12 * GIB,
      availableMemoryBytes: 3 * GIB,
      cpuCores: 8,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 10 * GIB
    })
    expect(rec.tierId).toBe('whisper-small')
  })

  it('selects whisper-base on 8 GB laptops or under tight memory/storage', () => {
    const eightGb = recommendWhisperDeviceTier({
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 4 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 50 * GIB
    })
    expect(eightGb.tierId).toBe('whisper-base')

    const tightRam = recommendWhisperDeviceTier({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 1.5 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 50 * GIB
    })
    expect(tightRam.tierId).toBe('whisper-base')

    const tightDisk = recommendWhisperDeviceTier({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 12 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 0.5 * GIB
    })
    expect(tightDisk.tierId).toBe('whisper-base')
  })

  it('treats unknown freeDiskBytes (null/undefined) as non-blocking', () => {
    const rec = recommendWhisperDeviceTier({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 8 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: null
    })
    expect(rec.tierId).toBe('whisper-turbo')
  })
})

describe('whisperIsoLanguageCode', () => {
  it('maps auto, empty, and unknown values to empty string for native auto-detection', () => {
    expect(whisperIsoLanguageCode('auto')).toBe('')
    expect(whisperIsoLanguageCode('AUTO')).toBe('')
    expect(whisperIsoLanguageCode('')).toBe('')
    expect(whisperIsoLanguageCode(undefined)).toBe('')
    expect(whisperIsoLanguageCode(null)).toBe('')
    expect(whisperIsoLanguageCode('Klingon')).toBe('')
  })

  it('maps every Settings LANGUAGE_NAMES display name to a valid ISO code', () => {
    for (const name of LANGUAGE_NAMES) {
      const code = whisperIsoLanguageCode(name)
      expect(code, `missing ISO code for ${name}`).toMatch(/^[a-z]{2,3}$/)
    }
    expect(whisperIsoLanguageCode('English')).toBe('en')
    expect(whisperIsoLanguageCode('French')).toBe('fr')
    expect(whisperIsoLanguageCode('Portuguese')).toBe('pt')
    expect(whisperIsoLanguageCode('Arabic')).toBe('ar')
    expect(whisperIsoLanguageCode('Japanese')).toBe('ja')
    expect(whisperIsoLanguageCode('Norwegian')).toBe('no')
    expect(whisperIsoLanguageCode('Haitian Creole')).toBe('ht')
  })

  it('accepts direct ISO codes and BCP-47 tags', () => {
    expect(whisperIsoLanguageCode('fr')).toBe('fr')
    expect(whisperIsoLanguageCode('fr-CA')).toBe('fr')
    expect(whisperIsoLanguageCode('pt_BR')).toBe('pt')
    expect(whisperIsoLanguageCode('zh-CN')).toBe('zh')
  })
})
