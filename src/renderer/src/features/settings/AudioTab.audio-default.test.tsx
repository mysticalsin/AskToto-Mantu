import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
vi.mock('../../lib/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/keys')>()),
  get isWindows() {
    return typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('win')
  }
}))

import { AudioTab } from './AudioTab'

const PUBLIC_EXTRAS = {
  hasApiKey: false,
  providerReady: false,
  visionReady: false,
  hasKeys: {},
  hasEncryption: true,
  resolvedMeetingsFolder: ''
}

function settingsFrom(value: unknown, present: boolean, managed: string[] = []): PublicSettings {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...PUBLIC_EXTRAS, managedKeys: managed }
  if (present) raw.audioSource = value
  else delete raw.audioSource
  return PublicSettingsSchema.parse(raw)
}

function choicePressed(html: string, label: string): boolean {
  const button = html.split('<button').find((part) => part.includes(`>${label}<`))
  if (!button) throw new Error(`no choice labelled ${label}`)
  const open = button.slice(0, button.indexOf('>'))
  return /aria-pressed="true"/.test(open)
}

function choiceDisabled(html: string, label: string): boolean {
  const button = html.split('<button').find((part) => part.includes(`>${label}<`))
  if (!button) throw new Error(`no choice labelled ${label}`)
  const open = button.slice(0, button.indexOf('>'))
  return /\sdisabled(?:=|"|\s|>)/.test(open) || open.includes('disabled')
}

function renderTab(settings: PublicSettings): string {
  return renderToStaticMarkup(
    createElement(AudioTab, {
      settings,
      patch: async (next) => ({ ...settings, ...next }),
      refreshSettings: async () => undefined
    })
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Settings says when Quiet mode keeps automatic answers from showing', () => {
  const rowsWith = (note: string, over: Partial<PublicSettings>): number => {
    vi.stubGlobal('window', { toto: {} })
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    return renderTab({ ...settingsFrom('both', true), ...over }).split(note).length - 1
  }

  it('on the rows for automatic cards, Auto-answer and Instant suggestions', () => {
    expect(rowsWith('Quiet mode holds this back during calls.', { quietMode: 'calls-and-screen-sharing' })).toBe(3)
    expect(rowsWith('Quiet mode holds this back.', { quietMode: 'always' })).toBe(3)
    expect(rowsWith('Quiet mode holds this back', { quietMode: 'off' })).toBe(0)
  })

  it('not on "Only when I ask", which shows no automatic card to hold back', () => {
    expect(rowsWith('Quiet mode holds this back', { quietMode: 'always', interruptionMode: 'manual' })).toBe(2)
  })
})

describe('Settings shows meeting audio on for a new install', () => {
  it('presses Both, and not You, when audioSource was never saved', () => {
    vi.stubGlobal('window', { toto: {} })
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    const html = renderTab(settingsFrom(undefined, false))
    expect(choicePressed(html, 'Both')).toBe(true)
    expect(choicePressed(html, 'Them')).toBe(false)
    expect(choicePressed(html, 'You')).toBe(false)
    expect(choiceDisabled(html, 'Both')).toBe(false)
    expect(html).toContain('You + them')
    expect(html).toContain('Needs Mic + Screen Recording')
    expect(html).not.toContain('aria-pressed="true">You')
  })

  it('presses You and leaves it enabled when the person chose mic', () => {
    vi.stubGlobal('window', { toto: {} })
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    const html = renderTab(settingsFrom('mic', true))
    expect(choicePressed(html, 'You')).toBe(true)
    expect(choicePressed(html, 'Both')).toBe(false)
    expect(choicePressed(html, 'Them')).toBe(false)
    expect(choiceDisabled(html, 'You')).toBe(false)
  })

  it('shows Both pressed but locked when the organization omits the key and locks the choice', () => {
    vi.stubGlobal('window', { toto: {} })
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const html = renderTab(settingsFrom(undefined, false, ['audioSource']))
    expect(choicePressed(html, 'Both')).toBe(true)
    expect(choiceDisabled(html, 'Both')).toBe(true)
    expect(choiceDisabled(html, 'You')).toBe(true)
    expect(html).toContain('Your organization chooses whose audio is transcribed')
  })

  it('shows You pressed and locked when the organization set mic', () => {
    vi.stubGlobal('window', { toto: {} })
    const html = renderTab(settingsFrom('mic', true, ['audioSource']))
    expect(choicePressed(html, 'You')).toBe(true)
    expect(choicePressed(html, 'Both')).toBe(false)
    expect(choiceDisabled(html, 'You')).toBe(true)
  })

  it('shows Them pressed when that exact choice was saved', () => {
    vi.stubGlobal('window', { toto: {} })
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    const html = renderTab(settingsFrom('system', true))
    expect(choicePressed(html, 'Them')).toBe(true)
    expect(choicePressed(html, 'Both')).toBe(false)
    expect(choicePressed(html, 'You')).toBe(false)
    expect(html).toContain('The other person')
  })
})
