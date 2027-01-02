import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from '@shared/ipc'
import { button, installDocument } from '../../test-helpers/brain-record-share-dom'
import { AudioTab } from './AudioTab'

afterEach(() => {
  vi.unstubAllGlobals()
})

// Chromium names the devices only while the app holds a capture.
describe('Settings microphone list', () => {
  it('shows the device names after "Show device names"', async () => {
    let live = false
    vi.stubGlobal('navigator', {
      platform: 'MacIntel',
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'audioinput', deviceId: live ? 'desk' : '', label: live ? 'Desk microphone' : '' }
        ],
        getUserMedia: async () => ({ getTracks: () => [] }),
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }
    })
    const doc = installDocument()
    const toto = {
      getPermissions: async () => ({ microphone: 'unknown', screenRecording: 'granted' }),
      getInputSessionContext: async () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      startInputSession: async () => {
        live = true
        return { ok: true, lease: { sessionId: 'a'.repeat(48) } }
      },
      confirmInputSession: async () => true,
      stopInputSession: async () => {
        live = false
        return { ok: true }
      }
    }
    Object.assign(window, {
      toto: new Proxy(toto, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => () => undefined) })
    })
    const settings = PublicSettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      hasApiKey: false,
      providerReady: false,
      visionReady: false,
      hasKeys: {},
      hasEncryption: true,
      resolvedMeetingsFolder: '',
      managedKeys: []
    })
    const host = doc.createElement('div')
    const root = createRoot(host as unknown as Element)
    await act(async () =>
      root.render(
        createElement(AudioTab, {
          settings,
          part: 'capture',
          patch: async () => settings,
          refreshSettings: async () => undefined
        })
      )
    )
    await act(async () => button(host, 'Show device names')!.click())
    await act(async () => new Promise((done) => setTimeout(done, 0)))

    expect(host.textContent).toContain('Desk microphone')
    expect(live).toBe(false)
    await act(async () => root.unmount())
  })
})
