import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechPackBridge } from './SpeechPackSection'
import type { OptionalComponentsBridge } from './OptionalComponentsSection'
import { OnDeviceSpeechSettings } from './OnDeviceSpeechSettings'

const bridge = {} as SpeechPackBridge & OptionalComponentsBridge

async function appleOption(windows: boolean): Promise<string> {
  vi.resetModules()
  vi.doMock('../../lib/keys', async () => {
    const actual = await vi.importActual<typeof import('../../lib/keys')>('../../lib/keys')
    return { ...actual, isWindows: windows }
  })
  const { OnDeviceSpeechSettings } = await import('./OnDeviceSpeechSettings')
  const html = renderToStaticMarkup(
    createElement(OnDeviceSpeechSettings, {
      settings: { asrEngine: 'parakeet', asrQuality: 'best', managedKeys: [] },
      patch: () => undefined,
      bridge,
      bundled: true
    })
  )
  return html.match(/<option\b[^>]*value="apple"[^>]*>[^<]*<\/option>/)?.[0] ?? ''
}

describe('Apple Speech on Windows (BTN-02)', () => {
  it('disables Apple Speech on Windows and says it is only on a Mac', async () => {
    const option = await appleOption(true)

    expect(option).toContain('Apple Speech · only on a Mac')
    expect(option).toMatch(/\sdisabled(?:=|>|\s)/)
  })

  it('leaves Apple Speech selectable on a Mac', async () => {
    const option = await appleOption(false)

    expect(option).toContain('Apple Speech · on-device')
    expect(option).not.toMatch(/\sdisabled(?:=|>|\s)/)
  })
})

describe('the Parakeet card before the page knows Parakeet is here', () => {
  it('says Selected, not In use', () => {
    const html = renderToStaticMarkup(
      createElement(OnDeviceSpeechSettings, {
        settings: { asrEngine: 'parakeet', asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        bridge,
        bundled: true
      })
    )
    const card = html.match(/<button[^>]*data-speech-engine-option="parakeet".*?<\/button>/)?.[0] ?? ''
    expect(card).toContain('>Selected<')
    expect(card).not.toContain('>In use<')
  })
})

describe('the Parakeet card in a full package before main has answered', () => {
  it('does not take the package type as proof that Parakeet is here', async () => {
    vi.resetModules()
    vi.doMock('./SpeechBackupStatus', () => ({
      SpeechBackupStatus: () => null,
      useSpeechBackup: () => ({ lean: false, backup: null, parakeet: null, refresh: () => undefined })
    }))
    const { OnDeviceSpeechSettings } = await import('./OnDeviceSpeechSettings')
    const html = renderToStaticMarkup(
      createElement(OnDeviceSpeechSettings, {
        settings: { asrEngine: 'parakeet', asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        bridge,
        bundled: true
      })
    )
    vi.doUnmock('./SpeechBackupStatus')
    const card = html.match(/<button[^>]*data-speech-engine-option="parakeet".*?<\/button>/)?.[0] ?? ''
    expect(card).toContain('>Selected<')
    expect(card).not.toContain('>In use<')
  })
})

describe('Cohere in the engine list', () => {
  it('cannot be chosen on a computer that cannot run it, and says so', async () => {
    vi.resetModules()
    vi.doMock('./speech-tier-store', async () => ({
      ...(await vi.importActual<typeof import('./speech-tier-store')>('./speech-tier-store')),
      useSpeechTierState: () => ({ status: 'ready', progress: 1, cohere: { available: false, status: 'idle' } })
    }))
    const { OnDeviceSpeechSettings } = await import('./OnDeviceSpeechSettings')
    const html = renderToStaticMarkup(
      createElement(OnDeviceSpeechSettings, {
        settings: { asrEngine: 'parakeet', asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        bridge,
        bundled: true
      })
    )
    vi.doUnmock('./speech-tier-store')
    const option = html.match(/<option\b[^>]*value="cohere"[^>]*>[^<]*<\/option>/)?.[0] ?? ''
    expect(option).toContain('not available on this computer')
    expect(option).toMatch(/\sdisabled(?:=|>|\s)/)
  })
})

describe('TinyASR in the engine list', () => {
  it('can be chosen', () => {
    const html = renderToStaticMarkup(
      createElement(OnDeviceSpeechSettings, {
        settings: { asrEngine: 'tinyasr', asrQuality: 'best', managedKeys: [] },
        patch: () => undefined,
        bridge,
        bundled: true
      })
    )
    expect(html.match(/<option\b[^>]*value="tinyasr"[^>]*>[^<]*<\/option>/)?.[0]).toContain('TinyASR · ')
  })
})
