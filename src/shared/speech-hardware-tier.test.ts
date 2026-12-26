import { describe, expect, it } from 'vitest'
import {
  SUPERWHISPER_S1_MINI_SPEC,
  isS1MiniSha256Match,
  selectHardwareSpeechProfile,
  type SpeechEngineOption
} from './speech-hardware-tier'

const GIB = 1024 ** 3

describe('Hardware-tiered speech selection (superwhisper/s1-mini default for very low-end)', () => {
  it('pins superwhisper/s1-mini to an immutable 40-char HuggingFace commit SHA and exact verified SHA-256', () => {
    expect(SUPERWHISPER_S1_MINI_SPEC.revision).toBe('34add00a48a2e5d24e5a4ee5405a99620a3a240c')
    expect(SUPERWHISPER_S1_MINI_SPEC.sha256).toBe('3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634')
    expect(isS1MiniSha256Match('3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634')).toBe(true)
    expect(isS1MiniSha256Match('0'.repeat(64))).toBe(false)
    expect(SUPERWHISPER_S1_MINI_SPEC.bytes).toBe(484_219_808)
    expect(SUPERWHISPER_S1_MINI_SPEC.maxThreads).toBe(2)
    expect(SUPERWHISPER_S1_MINI_SPEC.url).toContain(SUPERWHISPER_S1_MINI_SPEC.revision)
  })

  it('defaults 4-core / 8 GB machines to superwhisper/s1-mini + compact Whisper Base + <= 2 threads', () => {
    const winLow = selectHardwareSpeechProfile({
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 3 * GIB,
      cpuCores: 4,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 20 * GIB
    })
    expect(winLow.hardwareClass).toBe('very-low-end')
    expect(winLow.s1MiniDefaultActive).toBe(true)
    expect(winLow.speechCleanupModel).toBe('superwhisper/s1-mini')
    expect(winLow.whisperTier.tierId).toBe('whisper-base')
    expect(winLow.recommendedEngine).toBe('whisper')
    expect(winLow.asrThreads).toBeLessThanOrEqual(2)

    const macLow = selectHardwareSpeechProfile({
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 3 * GIB,
      cpuCores: 4,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 20 * GIB
    })
    expect(macLow.s1MiniDefaultActive).toBe(true)
    expect(macLow.recommendedEngine).toBe('apple')
    expect(macLow.engineOrder).toEqual(['apple', 'whisper', 'parakeet'])
  })

  it('scales automatically to better speech models on stronger machines', () => {
    const mid = selectHardwareSpeechProfile({
      totalMemoryBytes: 12 * GIB,
      availableMemoryBytes: 5 * GIB,
      cpuCores: 6,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 30 * GIB
    })
    expect(mid.hardwareClass).toBe('balanced')
    expect(mid.s1MiniDefaultActive).toBe(false)
    expect(mid.whisperTier.tierId).toBe('whisper-small')
    expect(mid.recommendedEngine).toBe('parakeet')

    const high = selectHardwareSpeechProfile({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 16 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 100 * GIB
    })
    expect(high.hardwareClass).toBe('high-end')
    expect(high.s1MiniDefaultActive).toBe(false)
    expect(high.whisperTier.tierId).toBe('whisper-turbo')
    expect(high.speechCleanupModel).toBe('mistralai/voxtral-mini-4b-realtime-2602')
    expect(high.recommendedEngine).toBe('whisper')
    expect(high.qualityRank).toBeGreaterThan(mid.qualityRank)
  })

  it('filters cleanly to availableEngines among the 3 speech options', () => {
    const onlyParakeetAndWhisper: SpeechEngineOption[] = ['parakeet', 'whisper']
    const macLow = selectHardwareSpeechProfile(
      {
        totalMemoryBytes: 8 * GIB,
        availableMemoryBytes: 2 * GIB,
        cpuCores: 4,
        arch: 'arm64',
        platform: 'darwin'
      },
      { availableEngines: onlyParakeetAndWhisper }
    )
    expect(macLow.recommendedEngine).toBe('whisper')
    expect(macLow.engineOrder).toEqual(['whisper', 'parakeet'])
  })

  it('satisfies hardware monotonicity property across 400 randomized hardware pairs', () => {
    // Deterministic LCG for reproducible property verification
    let seed = 0x51a7beef
    const next = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 0xffffffff
    }
    const randSpecs = () => {
      const ramGB = [4, 6, 8, 12, 16, 24, 32, 64][Math.floor(next() * 8)]
      const availGB = Math.max(0.5, Math.min(ramGB, ramGB * (0.1 + next() * 0.8)))
      const cpuCores = [2, 4, 6, 8, 10, 12, 16][Math.floor(next() * 7)]
      const freeDiskGB = [0.4, 1.2, 3, 20, 100][Math.floor(next() * 5)]
      const platform = next() > 0.5 ? 'darwin' : 'win32'
      return {
        totalMemoryBytes: ramGB * GIB,
        availableMemoryBytes: availGB * GIB,
        cpuCores,
        arch: platform === 'darwin' ? 'arm64' : 'x64',
        platform,
        freeDiskBytes: freeDiskGB * GIB
      }
    }

    for (let i = 0; i < 400; i++) {
      const a = randSpecs()
      // Construct b strictly >= a on every hardware resource dimension
      const b = {
        ...a,
        totalMemoryBytes: a.totalMemoryBytes + Math.floor(next() * 32) * GIB,
        availableMemoryBytes: a.availableMemoryBytes + Math.floor(next() * 12) * GIB,
        cpuCores: a.cpuCores + Math.floor(next() * 8),
        freeDiskBytes: a.freeDiskBytes + Math.floor(next() * 50) * GIB
      }
      const profA = selectHardwareSpeechProfile(a)
      const profB = selectHardwareSpeechProfile(b)
      expect(profB.qualityRank).toBeGreaterThanOrEqual(profA.qualityRank)
      expect(profB.asrThreads).toBeGreaterThanOrEqual(profA.asrThreads)
      if (a.totalMemoryBytes <= 8 * GIB || a.cpuCores <= 4) {
        expect(profA.s1MiniDefaultActive).toBe(true)
        expect(profA.asrThreads).toBeLessThanOrEqual(2)
      }
    }
  })
})
