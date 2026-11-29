import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechPackBridge } from './SpeechPackSection'
import type { OptionalComponentsBridge } from './OptionalComponentsSection'

const bridge = {} as SpeechPackBridge & OptionalComponentsBridge

async function appleOption(platform: 'mac' | 'windows' | 'linux'): Promise<string> {
  vi.resetModules()
  vi.doMock('@shared/encryption-at-rest-copy', async () => {
    const actual = await vi.importActual<typeof import('@shared/encryption-at-rest-copy')>(
      '@shared/encryption-at-rest-copy'
    )
    return { ...actual, settingsCopyPlatform: () => platform }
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
  it('disables Apple Speech on Windows and Linux and says it is only on a Mac', async () => {
    for (const platform of ['windows', 'linux'] as const) {
      const option = await appleOption(platform)

      expect(option).toContain('Apple Speech · only on a Mac')
      expect(option).toMatch(/\sdisabled(?:=|>|\s)/)
    }
  })

  it('leaves Apple Speech selectable on a Mac', async () => {
    const option = await appleOption('mac')

    expect(option).toContain('Apple Speech · on-device')
    expect(option).not.toMatch(/\sdisabled(?:=|>|\s)/)
  })
})
