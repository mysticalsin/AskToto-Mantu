import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSpeechHardwareDefaults, SpeechModelCatalog } from './SpeechModelCatalog'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SpeechModelCatalog', () => {
  it('picks hardware-matched defaults for high-spec and low-end devices', () => {
    const highMac = buildSpeechHardwareDefaults({ ramGB: 36, cpuCores: 14, windows: false })
    // A strong computer can run Voxtral, but nothing transcribes with it, so it is never the recommendation.
    expect(highMac.recommendedAudioModel).toBe('superwhisper-s1-mini')
    expect(highMac.voxtralEligible).toBe(true)
    expect(highMac.whisperLabel).toBe('Whisper Large v3 Turbo')
    expect(highMac.summaryLine).toContain('36 GB RAM')

    const lowWin = buildSpeechHardwareDefaults({ ramGB: 8, cpuCores: 4, windows: true, platform: 'win32', arch: 'x64' })
    expect(lowWin.recommendedAudioModel).toBe('superwhisper-s1-mini')
    expect(lowWin.voxtralEligible).toBe(false)
    expect(lowWin.s1MiniDefault).toBe(true)
    expect(lowWin.whisperLabel).toBe('Whisper Base')

    const intelMac = buildSpeechHardwareDefaults({
      ramGB: 16,
      cpuCores: 8,
      windows: false,
      platform: 'darwin',
      arch: 'x64',
      recommendedTierId: 'whisper-small',
      voxtralEligible: false
    })
    expect(intelMac.whisperLabel).toBe('Whisper Small')
    expect(intelMac.voxtralEligible).toBe(false)
    expect(intelMac.recommendedAudioModel).toBe('superwhisper-s1-mini')
  })

  it('lists all live transcription engines and on-device audio models clearly for user selection', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'parakeet',
          asrQuality: 'best',
          managedKeys: [],
          localLlm: {
            enabled: false,
            modelId: 'mistral-voxtral-4b',
            useFor: { suggest: false, summary: false },
            fallback: false
          }
        },
        patch: () => undefined,
        platformWindows: false
      })
    )
    expect(html).toContain('Speech &amp; Audio models')
    expect(html).toContain('Parakeet v3')
    expect(html).toContain('Whisper Large v3 Turbo')
    expect(html).toContain('Apple Speech')
    expect(html).toContain('Cohere Transcribe 2 Nano (450M)')
    expect(html).toContain('14 languages')
    expect(html).toContain('Apache-2.0')
    expect(html).toContain('data-speech-engine-option="cohere"')
    // Nothing transcribes with it, so it is not offered.
    expect(html).not.toContain('Voxtral')
    expect(html).toContain('Superwhisper S1-mini')
    expect(html).toContain('Speak to Text')
    expect(html).not.toContain('Speak to write')
  })

  it('disables Apple Speech on Windows while keeping Parakeet, Whisper, Voxtral, and S1-mini selectable', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'whisper',
          asrQuality: 'best',
          managedKeys: [],
          localLlm: {
            enabled: false,
            modelId: 'superwhisper-s1-mini',
            useFor: { suggest: false, summary: false },
            fallback: false
          }
        },
        patch: () => undefined,
        platformWindows: true
      })
    )
    expect(html).toContain('Only on a Mac')
    expect(html).toMatch(/data-speech-engine-option="apple"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="parakeet"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="whisper"[^>]*disabled=""/)
    // Nothing transcribes with it, so it is not offered.
    expect(html).not.toContain('Voxtral')
    expect(html).toContain('Superwhisper S1-mini')
  })

  it('never says a chosen audio model is in use before it is known to be on this computer', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'parakeet',
          asrQuality: 'best',
          managedKeys: [],
          localLlm: {
            enabled: false,
            modelId: 'superwhisper-s1-mini',
            useFor: { suggest: false, summary: false },
            fallback: false
          }
        },
        patch: () => undefined,
        platformWindows: false
      })
    )
    const card = html.slice(html.indexOf('data-audio-model-option="superwhisper-s1-mini"'))
    expect(card).toContain('Selected')
    expect(card).not.toContain('In use')
  })

  it('fails closed on 0 GB or unverified hardware when the preload bridge is present', () => {
    const unknownHw = buildSpeechHardwareDefaults({ ramGB: 0, cpuCores: 0, windows: false })
    expect(unknownHw.voxtralEligible).toBe(false)
    expect(unknownHw.recommendedAudioModel).toBe('superwhisper-s1-mini')
    expect(unknownHw.whisperLabel).toBe('Whisper Base')

    vi.stubGlobal('window', {
      toto: { whisperTierState: async () => ({ status: 'unavailable', available: false, ramGB: 0, cpuCores: 0 }) }
    })
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'parakeet',
          asrQuality: 'best',
          managedKeys: [],
          localLlm: {
            enabled: false,
            modelId: 'superwhisper-s1-mini',
            useFor: { suggest: false, summary: false },
            fallback: false
          }
        },
        patch: () => undefined,
        platformWindows: false
      })
    )
    expect(html).toMatch(/data-speech-engine-option="cohere"[^>]*disabled=""/)
    expect(html).not.toContain('data-audio-model-option="mistral-voxtral-4b"')
    expect(html).not.toMatch(/data-speech-engine-option="parakeet"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-audio-model-option="superwhisper-s1-mini"[^>]*disabled=""/)
  })
})
