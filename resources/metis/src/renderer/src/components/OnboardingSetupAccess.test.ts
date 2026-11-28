import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '@shared/providers'
import { openSettingsTitle, osSettingsWhere } from '../lib/os-settings-copy'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { accessRowStatus, micRowStatus, setupRowsForSpeechPackPolicy } from '../lib/onboarding-setup-rows'
import { AccessSetupActions } from './OnboardingAccessSetup'
import { MicSetupActions } from './OnboardingMicSetup'
import { aiRowStatus } from './OnboardingExperience'

const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1])
const decode = (html: string): string => html.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&gt;/g, '>')

describe('P1 #5: onboarding permissions step', () => {
  it('lists an Accessibility row right after the microphone on macOS, the equivalent on Windows, order otherwise unchanged', () => {
    const mac = setupRowsForSpeechPackPolicy('offered', false)
    expect(mac.map((r) => r.key)).toEqual(['asr', 'brain', 'mic', 'access', 'screen', 'ai'])
    expect(mac.find((r) => r.key === 'access')?.label).toBe('Accessibility')
    const win = setupRowsForSpeechPackPolicy('offered', true)
    expect(win.map((r) => r.key)).toEqual(['asr', 'brain', 'mic', 'access', 'screen', 'ai'])
    expect(win.find((r) => r.key === 'access')?.label).not.toMatch(/Accessibility/)
  })

  it('macOS: only a grant is ready; denied, unknown or unreadable all need the user', () => {
    expect(accessRowStatus({ microphone: 'granted', accessibility: 'granted' }, false).state).toBe('ready')
    expect(accessRowStatus({ microphone: 'granted', accessibility: 'denied' }, false).state).toBe('action')
    expect(accessRowStatus({ microphone: 'granted', accessibility: 'unknown' }, false).state).toBe('action')
    expect(accessRowStatus({ microphone: 'granted' }, false).state).toBe('action')
    expect(accessRowStatus(null, false).state).toBe('action')
  })

  it('Linux: no Accessibility row and nothing to grant when the microphone is not denied', () => {
    if (settingsCopyPlatform() !== 'linux') return
    expect(setupRowsForSpeechPackPolicy('offered').find((row) => row.key === 'access')?.label).toBe('Typing and keys')
    expect(accessRowStatus({ microphone: 'not-required' }).state).toBe('ready')
    expect(accessRowStatus({ microphone: 'not-required' }).detail).toBe('Nothing extra to allow on this computer.')
    expect(accessRowStatus({ microphone: 'denied' }).detail).not.toMatch(/Windows/)
  })

  it('Windows: no Accessibility; the row follows the microphone privacy setting', () => {
    expect(accessRowStatus({ microphone: 'denied' }, true).state).toBe('action')
    expect(accessRowStatus({ microphone: 'granted' }, true).state).toBe('ready')
    expect(accessRowStatus({ microphone: 'unknown' }, true).state).toBe('ready')
  })

  it('macOS action: says why, opens System Settings, and re-checks; nothing when granted', () => {
    const html = renderToStaticMarkup(
      createElement(AccessSetupActions, { state: 'action', onOpen: () => {}, onRecheck: () => {}, windows: false })
    )
    expect(buttons(html)).toEqual([openSettingsTitle(false), 'Check again'])
    expect(decode(html)).toMatch(/Privacy & Security › Accessibility/)
    expect(html).not.toMatch(/Allow|Skip/)
    expect(
      renderToStaticMarkup(createElement(AccessSetupActions, { state: 'ready', onOpen: () => {}, onRecheck: () => {} }))
    ).toBe('')
  })

  it('Windows action: points at the microphone privacy page', () => {
    const html = renderToStaticMarkup(
      createElement(AccessSetupActions, { state: 'action', onOpen: () => {}, onRecheck: () => {}, windows: true })
    )
    expect(buttons(html)).toEqual([openSettingsTitle(true), 'Check again'])
    expect(decode(html)).toContain(osSettingsWhere('microphone', true))
  })

  it('the microphone row has a request button until it is granted, and the pane link once denied', () => {
    for (const windows of [false, true]) {
      expect(micRowStatus('not-required').state).toBe('ready')
      for (const status of ['unknown', undefined] as const) {
        const row = micRowStatus(status)
        expect(row.state).toBe('action')
        const html = renderToStaticMarkup(
          createElement(MicSetupActions, { state: row.state, onContinue: () => {}, windows, linux: false })
        )
        expect(buttons(html)).toEqual(['Continue'])
      }
      const denied = renderToStaticMarkup(
        createElement(MicSetupActions, { state: micRowStatus('denied').state, onContinue: () => {}, windows, linux: false })
      )
      expect(buttons(denied)).toEqual([openSettingsTitle(windows)])
      expect(buttons(renderToStaticMarkup(createElement(MicSetupActions, { state: 'ready', onContinue: () => {}, windows })))).toEqual([])
    }
  })
})

describe('P0 #2: "Your setup" shows the detected CLI as ready', () => {
  it('names the login Ask uses, ahead of the company default', () => {
    const r = aiRowStatus({
      providerReady: true,
      provider: 'claude-cli',
      cliConnected: { 'claude-cli': true },
      lastClickedCli: 'claude-cli'
    })
    expect(r).toEqual({ state: 'ready', detail: 'Ready: answers come from your Claude Code login' })
  })

  it('without a CLI the old company row is unchanged', () => {
    expect(aiRowStatus({ providerReady: true, provider: 'cloudflare', cliConnected: {} })).toEqual({
      state: 'ready',
      detail: 'Ready: Cloudflare AI connected'
    })
    expect(PROVIDERS['claude-cli'].kind).toBe('cli')
  })
})
