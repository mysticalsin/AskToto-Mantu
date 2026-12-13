import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildSpeechHardwareDefaults, SpeechModelCatalog } from './SpeechModelCatalog'

describe('SpeechModelCatalog', () => {
  it('picks hardware-matched defaults for high-spec and low-end devices', () => {
    const highMac = buildSpeechHardwareDefaults({ ramGB: 36, cpuCores: 14, windows: false })
    expect(highMac.recommendedAudioModel).toBe('mistral-voxtral-4b')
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
    expect(html).toContain('Parakeet TDT v3')
    expect(html).toContain('Cohere Transcribe 2 Nano')
    expect(html).toContain('Whisper Large v3 Turbo')
    expect(html).toContain('Apple Speech')
    expect(html).toContain('Mistral Voxtral Realtime 4B')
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
    expect(html).not.toMatch(/data-speech-engine-option="cohere-transcribe-2-nano"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="whisper"[^>]*disabled=""/)
    expect(html).toContain('Mistral Voxtral Realtime 4B')
    expect(html).toContain('Superwhisper S1-mini')
  })

  it('marks Cohere Transcribe 2 Nano as active main engine when selected', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'whisper',
          asrLocalModel: 'cohere-transcribe-2-nano',
          asrQuality: 'best',
          managedKeys: []
        },
        patch: () => undefined,
        platformWindows: false
      })
    )
    expect(html).toMatch(/data-speech-engine-option="cohere-transcribe-2-nano"[^>]*aria-pressed="true"/)
    expect(html).toMatch(/data-speech-engine-option="whisper"[^>]*aria-pressed="false"/)
  })
})
