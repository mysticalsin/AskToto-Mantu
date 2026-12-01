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

    const lowWin = buildSpeechHardwareDefaults({ ramGB: 8, cpuCores: 4, windows: true })
    expect(lowWin.recommendedAudioModel).toBe('superwhisper-s1-mini')
    expect(lowWin.voxtralEligible).toBe(false)
    expect(lowWin.s1MiniDefault).toBe(true)
    expect(lowWin.whisperLabel).toBe('Whisper Base')
  })

  it('lists all live transcription engines and on-device audio models clearly for user selection', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: {
          asrEngine: 'parakeet',
          asrQuality: 'best',
          managedKeys: [],
          localLlm: { enabled: true, modelId: 'mistral-voxtral-4b', fallback: 'off' }
        },
        patch: () => undefined
      })
    )
    expect(html).toContain('Speech &amp; Audio models')
    expect(html).toContain('Parakeet TDT v3')
    expect(html).toContain('Whisper Large v3 Turbo')
    expect(html).toContain('Apple Speech')
    expect(html).toContain('Mistral Voxtral Realtime 4B')
    expect(html).toContain('Superwhisper S1-mini')
    expect(html).toContain('Speak to Text')
    expect(html).not.toContain('Speak to write')
  })
})
