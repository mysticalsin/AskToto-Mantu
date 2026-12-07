import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechPackBridge } from './SpeechPackSection'
import type { OptionalComponentsBridge } from './OptionalComponentsSection'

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
