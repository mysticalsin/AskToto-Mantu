import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard } from './AiConnectCard'

const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] as string[] }

const row = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key === 'claude-cli' ? 'Claude Code' : key === 'cursor-cli' ? 'Cursor' : 'Codex',
  installed: true,
  signedIn: true,
  askProvider: key === 'cursor-cli' ? null : (key as AiCliFound['askProvider']),
  installHow: 'npm install',
  ...over
})

function html(found: AiCliFound[], variant: 'settings' | 'onboarding' = 'settings'): string {
  return renderToStaticMarkup(
    createElement(AiConnectCard, {
      settings,
      patch: async () => ({}) as never,
      variant,
      initialFound: found
    })
  )
}

describe('Connect CLI', () => {
  it('is one Connect CLI button on onboarding and one Connect your AI CLIs button in settings', () => {
    const onboard = html([row('claude-cli')], 'onboarding')
    expect(onboard).toContain('Connect CLI')
    expect(onboard).toContain('aria-busy="false"')
    expect(onboard).not.toContain('Connect your AI CLIs')
    expect(onboard).not.toMatch(/Connect (Claude Code|Codex|Cursor|Gemini|Dust)/)
    expect([...onboard.matchAll(/<button/g)]).toHaveLength(1)
    const settingsPage = html([row('claude-cli')], 'settings')
    expect(settingsPage).toContain('Connect your AI CLIs')
    expect(settingsPage).toContain('aria-busy="false"')
    expect(settingsPage).not.toMatch(/Connect (Claude Code|Codex|Cursor|Gemini|Dust)/)
  })

  it('shows Connected, Not signed in, and Not installed, and offers another default', () => {
    const page = html([
      row('claude-cli'),
      row('codex-cli', { signedIn: false, label: 'Codex' }),
      row('cursor-cli', { installed: false, signedIn: false, label: 'Cursor' })
    ])
    expect(page).toContain('Connected')
    expect(page).toContain('Found, sign-in needed')
    expect(page).toContain('Not installed')
    expect(page).not.toContain('Sign-in not confirmed')
    expect(page).not.toContain('Found. Not used for answers yet.')
    const withChoice = html([row('claude-cli'), row('codex-cli', { label: 'Codex' })], 'settings')
    expect(withChoice).toContain('Use')
    expect(withChoice).toContain('aria-label="Use Codex as the default"')
  })
})
