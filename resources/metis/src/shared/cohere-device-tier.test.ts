import { describe, expect, it } from 'vitest'
import {
  COHERE_DEVICE_TIERS,
  COHERE_SUPPORTED_LANGUAGES,
  cohereIsoLanguageCode,
  cohereTierFileUrl,
  evaluateCohereHardware
} from './cohere-device-tier'

const GIB = 1024 ** 3

describe('cohere-device-tier', () => {
  it('pins every file to a 40-hex immutable HuggingFace commit and valid SHA-256', () => {
    for (const spec of Object.values(COHERE_DEVICE_TIERS)) {
      expect(spec.revision).toMatch(/^[0-9a-f]{40}$/)
      expect(spec.license).toBe('Apache-2.0')
      expect(spec.files.length).toBeGreaterThanOrEqual(4)
      expect(spec.totalBytes).toBe(spec.files.reduce((sum, f) => sum + f.bytes, 0))
      for (const file of spec.files) {
        expect(file.bytes).toBeGreaterThan(0)
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        const url = cohereTierFileUrl(spec, file)
        expect(url).toContain(`/resolve/${spec.revision}/${file.filename}`)
        expect(url).not.toContain('/resolve/main/')
      }
    }
  })

  it('gates out 4 GB RAM PCs while enabling 8 GB balanced and 16+ GB high-spec machines', () => {
    const low4gb = evaluateCohereHardware({
      totalMemoryBytes: 4 * GIB,
      availableMemoryBytes: 1.8 * GIB,
      cpuCores: 4,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 20 * GIB
    })
    expect(low4gb.eligible).toBe(false)
    expect(low4gb.recommended).toBe(false)
    expect(low4gb.reason).toContain('8 GB RAM')

    const balanced8gb = evaluateCohereHardware({
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 3 * GIB,
      cpuCores: 4,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 20 * GIB
    })
    expect(balanced8gb.eligible).toBe(true)
    expect(balanced8gb.recommended).toBe(false)
    expect(balanced8gb.threads).toBeLessThanOrEqual(2)
    expect(balanced8gb.tierId).toBe('cohere-transcribe-2-nano')

    const highSpec = evaluateCohereHardware({
      totalMemoryBytes: 36 * GIB,
      availableMemoryBytes: 14 * GIB,
      cpuCores: 14,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 100 * GIB
    })
    expect(highSpec.eligible).toBe(true)
    expect(highSpec.recommended).toBe(true)
    expect(highSpec.threads).toBe(4)

    const lowDisk = evaluateCohereHardware({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 8 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 500 * 1024 * 1024
    })
    expect(lowDisk.eligible).toBe(false)
    expect(lowDisk.eligibleForRuntime).toBe(true)
    expect(lowDisk.threads).toBe(4)
    expect(lowDisk.reason).toContain('disk space')

    const runtimeFloorOnly = evaluateCohereHardware({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 1.6 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 100 * 1024 * 1024
    })
    expect(runtimeFloorOnly.eligible).toBe(false)
    expect(runtimeFloorOnly.eligibleForRuntime).toBe(true)

    const belowRuntimeFloor = evaluateCohereHardware({
      totalMemoryBytes: 16 * GIB,
      availableMemoryBytes: 1.2 * GIB,
      cpuCores: 8,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 20 * GIB
    })
    expect(belowRuntimeFloor.eligible).toBe(false)
    expect(belowRuntimeFloor.eligibleForRuntime).toBe(false)
  })

  it('resolves all 14 supported languages and never returns an empty language string', () => {
    expect(COHERE_SUPPORTED_LANGUAGES).toHaveLength(14)
    expect(cohereIsoLanguageCode('French')).toBe('fr')
    expect(cohereIsoLanguageCode('fr-CA')).toBe('fr')
    expect(cohereIsoLanguageCode('Spanish')).toBe('es')
    expect(cohereIsoLanguageCode('Chinese')).toBe('zh')
    expect(cohereIsoLanguageCode('Japanese')).toBe('ja')
    expect(cohereIsoLanguageCode('auto', 'fr-FR')).toBe('fr')
    expect(cohereIsoLanguageCode('auto', 'uk-UA')).toBe('en')
    expect(cohereIsoLanguageCode(undefined, null)).toBe('en')
    expect(cohereIsoLanguageCode('Hindi')).toBe('en')
  })
})
