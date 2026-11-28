import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MicSetupActions } from './OnboardingMicSetup'

// These rows pin the macOS copy and deep links. Node exposes the host's navigator.platform, so on a Windows
// runner isWindows would be true and the rows would render their Windows variants instead.
vi.mock('../lib/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/keys')>()),
  isWindows: false,
  isLinux: false
}))

/**
 * C26 (HIG P3) — a pre-alert row explains why first, then offers ONE button titled "Continue" that opens the
 * system alert. Never "Allow" (the system alert owns that word), and no second control that skips the alert.
 */
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1])
const noop = (): void => {}

describe('C26 — onboarding microphone row', () => {
  it('not yet asked: the why-copy, then exactly one "Continue" described by it', () => {
    const html = renderToStaticMarkup(createElement(MicSetupActions, { state: 'action', onContinue: noop }))
    expect(html).toContain('Lets Métis hear your side of the call.')
    expect(buttons(html)).toEqual(['Continue'])
    expect(html).not.toMatch(/Allow/)
    const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1]
    expect(describedBy).toBeTruthy()
    expect(html).toContain(`id="${describedBy}"`)
    expect(html.indexOf('Lets Métis hear')).toBeLessThan(html.indexOf('<button'))
  })

  it('denied: no prompt button, the "won\'t ask again" copy and the Privacy pane deep link', () => {
    const html = renderToStaticMarkup(createElement(MicSetupActions, { state: 'blocked', onContinue: noop }))
    expect(html).toContain('macOS won&#x27;t ask again once you&#x27;ve said no.')
    expect(buttons(html)).toEqual(['Open System Settings'])
    expect(html).toContain('Turn on Métis in System Settings › Privacy &amp; Security › Microphone.')
  })

  it('Linux denied: no Mac pane and no System Settings button', () => {
    const html = renderToStaticMarkup(
      createElement(MicSetupActions, { state: 'blocked', onContinue: noop, linux: true })
    )
    expect(html).toContain('There is no settings page for this on this computer.')
    expect(html).not.toMatch(/macOS|System Settings/)
    expect(buttons(html)).toEqual([])
  })

  it('granted (or still checking): nothing to ask, so no actions', () => {
    for (const state of ['ready', 'checking', 'loading', 'skipped'] as const) {
      expect(renderToStaticMarkup(createElement(MicSetupActions, { state, onContinue: noop }))).toBe('')
    }
  })
})

describe('C32 — the same rows on Windows (platform injected, any host)', () => {
  it('microphone denied: Windows copy with the exact click path and one "Open Settings"', () => {
    const html = renderToStaticMarkup(
      createElement(MicSetupActions, { state: 'blocked', onContinue: noop, windows: true })
    )
    expect(buttons(html)).toEqual(['Open Settings'])
    expect(html).toContain('Settings › Privacy &amp; security › Microphone.')
    expect(html).not.toMatch(/macOS/)
  })
})
