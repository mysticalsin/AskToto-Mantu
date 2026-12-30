import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COHERE_DEVICE_TIERS, type CohereDeviceTierId } from '@shared/cohere-device-tier'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import { SPEECH_MODELS, type SpeechModelId } from '@shared/speech-model-table'
import { tinyAsrFilesFor } from '@shared/tinyasr-packs'
import { WHISPER_DEVICE_TIERS, type WhisperDeviceTierId } from '@shared/whisper-device-tier'
import { AUDIO_ENGINE_KEYWORDS } from './audio-tab-keywords'
import { buildSpeechHardwareDefaults, SpeechModelCatalog } from './SpeechModelCatalog'

afterEach(() => {
  vi.unstubAllGlobals()
})

const render = (asrEngine: 'parakeet' | 'whisper', platformWindows: boolean): string =>
  renderToStaticMarkup(
    createElement(SpeechModelCatalog, {
      settings: { asrEngine, asrQuality: 'best', managedKeys: [] },
      patch: () => undefined,
      platformWindows
    })
  )

describe('SpeechModelCatalog', () => {
  it('picks hardware-matched defaults for high-spec and low-end devices', () => {
    const highMac = buildSpeechHardwareDefaults({ ramGB: 36, cpuCores: 14, windows: false })
    expect(highMac.whisperLabel).toBe('Whisper Large v3 Turbo')
    expect(highMac.summaryLine).toContain('36 GB RAM')

    const lowWin = buildSpeechHardwareDefaults({ ramGB: 8, cpuCores: 4, windows: true, platform: 'win32', arch: 'x64' })
    expect(lowWin.whisperLabel).toBe('Whisper Base')

    const intelMac = buildSpeechHardwareDefaults({
      ramGB: 16,
      cpuCores: 8,
      windows: false,
      platform: 'darwin',
      arch: 'x64',
      recommendedTierId: 'whisper-small'
    })
    expect(intelMac.whisperLabel).toBe('Whisper Small')
  })

  it('names one speech model in the summary line, with no second model after it', () => {
    const line = (ramGB: number, cpuCores: number): string =>
      buildSpeechHardwareDefaults({ ramGB, cpuCores, locale: 'en-US', windows: true }).summaryLine

    expect(line(4, 2)).toBe('Compact device (4 GB RAM · 2 cores) · Default: TinyASR')
    expect(line(8, 4)).toBe('Compact device (8 GB RAM · 4 cores) · Default: Cohere Transcribe 2 Nano')
    expect(line(32, 12)).toBe('High-spec device (32 GB RAM · 12 cores) · Default: Parakeet v3')
  })

  it('lists all live transcription engines clearly for user selection', () => {
    const html = render('parakeet', false)
    expect(html).toContain('Speech &amp; Audio models')
    expect(html).toContain('Parakeet v3')
    expect(html).toContain('Whisper Large v3 Turbo')
    expect(html).toContain('Apple Speech')
    expect(html).toContain('Cohere Transcribe 2 Nano (450M)')
    expect(html).toContain('14 languages')
    expect(html).toContain('Apache-2.0')
    expect(html).toContain('data-speech-engine-option="cohere"')
    expect(html).toContain('Speak to Text')
    expect(html).not.toContain('Speak to write')
    // Cohere is fetched once it is chosen, not for every computer.
    expect(html).not.toContain('Auto-downloads')
    // Some cards below can be disabled, so the line does not promise every one of them.
    expect(html).toContain('You can pick another model below.')
  })

  // Local AI is removed from the product (shared/ipc.ts), so no model for it can be downloaded or used.
  it.each([true, false])('offers no on-device audio or cleanup model (Windows: %s)', (windows) => {
    const html = render('parakeet', windows)
    expect(html).not.toContain('data-audio-model-option')
    expect(html).not.toContain('On-device Audio AI')
    expect(html).not.toContain('S1-mini')
    expect(html).not.toContain('Voxtral')
    expect(AUDIO_ENGINE_KEYWORDS).not.toContain('s1-mini')
    expect(AUDIO_ENGINE_KEYWORDS).not.toContain('superwhisper')
  })

  it.each([true, false])('shows only speech models that can be downloaded or are built in (Windows: %s)', (windows) => {
    const cards = [
      ...render('parakeet', windows).matchAll(/<button[^>]*data-speech-engine-option="([^"]+)".*?<\/button>/g)
    ]
    expect(cards.map((card) => card[1])).toEqual(['parakeet', 'whisper', 'cohere', 'tinyasr', 'apple'])
    for (const [markup, engine] of cards) {
      if (engine === 'apple') {
        // Part of macOS. A Windows computer cannot pick it.
        expect(markup).toContain(windows ? 'disabled=""' : 'macOS built-in')
        continue
      }
      const rows = SPEECH_MODELS.filter((row) => row.engine === engine)
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.downloadBytes).toBeGreaterThan(0)
        // Parakeet has its own speech pack; the others are fetched from their pinned file list.
        if (row.engine === 'whisper') {
          expect(WHISPER_DEVICE_TIERS[row.id as WhisperDeviceTierId].files.length).toBeGreaterThan(0)
        } else if (row.engine === 'cohere') {
          expect(COHERE_DEVICE_TIERS[row.id as CohereDeviceTierId].files.length).toBeGreaterThan(0)
        } else if (row.engine === 'tinyasr') {
          expect(tinyAsrFilesFor('auto', 'en-US').length).toBeGreaterThan(0)
        }
      }
    }
  })

  it('disables Apple Speech on Windows while keeping Parakeet and Whisper selectable', () => {
    const html = render('whisper', true)
    expect(html).toContain('Only on a Mac')
    expect(html).toMatch(/data-speech-engine-option="apple"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="parakeet"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="whisper"[^>]*disabled=""/)
  })

  it('fails closed on 0 GB or unverified hardware when the preload bridge is present', () => {
    const unknownHw = buildSpeechHardwareDefaults({ ramGB: 0, cpuCores: 0, windows: false })
    expect(unknownHw.whisperLabel).toBe('Whisper Base')

    vi.stubGlobal('window', {
      toto: { whisperTierState: async () => ({ status: 'unavailable', available: false, ramGB: 0, cpuCores: 0 }) }
    })
    const html = render('parakeet', false)
    expect(html).toMatch(/data-speech-engine-option="cohere"[^>]*disabled=""/)
    expect(html).not.toMatch(/data-speech-engine-option="parakeet"[^>]*disabled=""/)
  })
})

const answer = (picked: SpeechModelId, parakeetProblem?: SpeechModelCard['problem']): SpeechModelCard[] =>
  SPEECH_MODELS.map((row) => ({
    id: row.id,
    label: row.label,
    downloadBytes: row.downloadBytes,
    languages: row.languages,
    state: 'not-downloaded',
    progress: 0,
    picked: row.id === picked,
    ...(row.id === 'parakeet-v3' && parakeetProblem ? { problem: parakeetProblem } : {})
  }))

const page = (models: SpeechModelCard[], parakeetReady: boolean): string =>
  renderToStaticMarkup(
    createElement(SpeechModelCatalog, {
      settings: { asrEngine: 'parakeet', asrQuality: 'best', managedKeys: [] },
      patch: () => undefined,
      platformWindows: true,
      models,
      parakeetReady
    })
  )

const cardOf = (html: string, engine: string): string =>
  html.match(new RegExp(`<button[^>]*data-speech-engine-option="${engine}".*?</button>`))?.[0] ?? ''

describe('the speech cards say only what is true on this computer', () => {
  it('says Parakeet is in use only once it is on this computer', () => {
    expect(cardOf(page([], false), 'parakeet')).toContain('>Selected<')
    expect(cardOf(page([], false), 'parakeet')).not.toContain('>In use<')
    expect(cardOf(page([], true), 'parakeet')).toContain('>In use<')
  })

  it('gives the Parakeet card the same warning as its card under Speech on this computer', () => {
    expect(cardOf(page(answer('whisper-base', 'memory'), true), 'parakeet')).toContain('May slow this computer down')
    expect(cardOf(page(answer('parakeet-v3'), true), 'parakeet')).not.toContain('May slow this computer down')
  })

  it('takes the device default from the model main picked', () => {
    const html = page(answer('whisper-base'), true)
    expect(cardOf(html, 'whisper')).toContain('Device default')
    expect(cardOf(html, 'parakeet')).not.toContain('Device default')
  })

  it('never marks or offers a switched-off card as the default', () => {
    // A bridge that has not answered: the hardware is unknown, so the Cohere card is off.
    vi.stubGlobal('window', { toto: { whisperTierState: async () => ({ status: 'unavailable', ramGB: 0 }) } })
    const html = page(answer('cohere-transcribe-2-nano'), true)
    expect(cardOf(html, 'cohere')).toContain('disabled=""')
    expect(html).not.toContain('Device default')
    expect(html).not.toContain('Use device default')
  })
})

describe('a pinned language Parakeet lacks', () => {
  it('shows Parakeet as selected and Whisper as the one in use', () => {
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: { asrEngine: 'parakeet', asrLanguage: 'Japanese', asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        platformWindows: true,
        parakeetReady: true
      })
    )
    expect(cardOf(html, 'parakeet')).toContain('>Selected<')
    expect(cardOf(html, 'parakeet')).not.toContain('>In use<')
    expect(cardOf(html, 'whisper')).toContain('>In use<')
  })
})

describe('the TinyASR card', () => {
  const tiny = (asrLanguage: string, over: Partial<SpeechModelCard> = {}): string => {
    const models = answer('tinyasr-v1').map((card) => (card.id === 'tinyasr-v1' ? { ...card, ...over } : card))
    const html = renderToStaticMarkup(
      createElement(SpeechModelCatalog, {
        settings: { asrEngine: 'tinyasr', asrLanguage, asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        platformWindows: true,
        models
      })
    )
    return cardOf(html, 'tinyasr')
  }

  it('says who makes it, the licence, the size for the language and how to get it', () => {
    const card = tiny('auto')
    expect(card).toContain('Telegram')
    expect(card).toContain('73 languages · 70 MB · Apache-2.0')
    expect(card).toContain('Download it under Speech on this computer')
    expect(card).toContain('>Selected<')
    expect(card).toContain('Device default')
  })

  it('shows the download, then is in use once the model is here', () => {
    expect(tiny('auto', { state: 'downloading', progress: 0.4 })).toContain('Downloading for your device (40%)')
    const ready = tiny('French', { state: 'in-use' })
    expect(ready).toContain('Installed offline')
    expect(ready).toContain('>In use<')
  })

  it('says nothing about its files where it may not be used or cannot run', () => {
    const blocked = tiny('auto', { state: 'blocked' })
    expect(blocked).toContain('Your organization manages this.')
    expect(blocked).not.toContain('Download it under')
    const dead = tiny('auto', { state: 'selected', problem: 'component', whisperStandsIn: true })
    expect(dead).toContain('Whisper does the meetings.')
    expect(dead).toContain('disabled=""')
    expect(dead).not.toContain('Installed offline')
    expect(dead).not.toContain('>In use<')
  })

  it('names no size for a language it does not know, and says Whisper takes those meetings', () => {
    const card = tiny('Welsh', { state: 'ready' })
    expect(card).toContain('73 languages · Apache-2.0')
    expect(card).toContain('Whisper does those meetings')
    expect(card).not.toContain('>In use<')
  })
})
