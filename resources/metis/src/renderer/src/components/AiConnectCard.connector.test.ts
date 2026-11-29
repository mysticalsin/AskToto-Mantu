import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard } from './AiConnectCard'

const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] as string[] }

const row = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label:
    key === 'claude-cli' ? 'Claude Code' : key === 'codex-cli' ? 'Codex' : key === 'cursor-cli' ? 'Cursor agent' : key,
  installed: true,
  signedIn: true,
  askProvider:
    key === 'cursor-cli' || key === 'grok-cli' || key === 'dust-cli' ? null : (key as AiCliFound['askProvider']),
  installHow: 'npm install -g example-cli',
  ...over
})

function html(
  found: AiCliFound[] | undefined,
  over: Partial<typeof settings> = {},
  variant: 'settings' | 'onboarding' = 'settings'
): string {
  return renderToStaticMarkup(
    createElement(AiConnectCard, {
      settings: { ...settings, ...over },
      patch: async () => ({}) as never,
      variant,
      initialFound: found
    })
  )
}

function card(markup: string, key: string): string {
  const match = markup.match(new RegExp(`<li[^>]*data-ai-cli="${key}"[\\s\\S]*?</li>`))
  expect(match, key).toBeTruthy()
  return match?.[0] ?? ''
}

describe('Connect your AI CLIs', () => {
  it('is one settings button and leaves the onboarding button named Connect CLI', () => {
    const settingsPage = html(undefined)
    expect(settingsPage).toContain('Connect your AI CLIs')
    expect(settingsPage).toContain('Nothing is installed')
    expect([...settingsPage.matchAll(/<button/g)]).toHaveLength(1)
    expect(settingsPage).not.toMatch(/Connect (Claude Code|Codex|Cursor|Gemini|Dust)/)
    const onboarding = html([row('claude-cli')], {}, 'onboarding')
    expect(onboarding).toContain('Connect CLI')
    expect(onboarding).not.toContain('Connect your AI CLIs')
    expect([...onboarding.matchAll(/<button/g)]).toHaveLength(1)
  })

  it('renders icon, name, version, status, a switch, and Re-scan from one sweep', () => {
    const page = html([
      row('claude-cli', { version: '2.1.4' } as Partial<AiCliFound>),
      row('codex-cli', {
        signedIn: false,
        version: 'person@example.com C:\\Users\\someone\\codex.exe'
      } as Partial<AiCliFound>),
      row('cursor-cli', { installed: false, signedIn: false, version: '9.9.9' } as Partial<AiCliFound>)
    ])
    expect(page).toContain('Re-scan')
    expect(page).toContain('motion-reduce:transition-none')
    expect(page).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(/)
    const claude = card(page, 'claude-cli')
    expect(claude).toContain('data-cli-icon')
    expect(claude).toContain('Claude Code')
    expect(claude).toContain('2.1.4')
    expect(claude).toContain('Connected')
    expect(claude).toContain('role="switch"')
    expect(claude).toContain('aria-checked="true"')
    expect(claude).toContain('var(--cl-primary)')
    expect(claude).toContain('var(--cl-foreground)')
    expect(claude).not.toContain('var(--color-cli-claude)')
    const codex = card(page, 'codex-cli')
    expect(codex).toContain('Found, sign-in needed')
    expect(codex).toContain('aria-checked="false"')
    expect(codex).toContain('disabled=""')
    expect(codex).not.toContain('example.com')
    expect(codex).not.toContain('Users')
    const cursor = card(page, 'cursor-cli')
    expect(cursor).toContain('Not installed')
    expect(cursor).not.toContain('9.9.9')
    expect(cursor).toContain('How to install')
    expect(cursor).toContain('npm install -g example-cli')
    expect(cursor).toContain('disabled=""')
  })

  it('keeps a saved choice switched on, and a limit or block on that row', () => {
    const saved = html(
      [row('claude-cli'), row('codex-cli', { version: '0.44.0' } as Partial<AiCliFound>)],
      { lastClickedCli: 'codex-cli', cliConnected: { 'codex-cli': true, 'claude-cli': true } }
    )
    expect(card(saved, 'codex-cli')).toContain('aria-checked="true"')
    expect(card(saved, 'codex-cli')).toContain('0.44.0')
    expect(card(saved, 'claude-cli')).toContain('aria-checked="false"')
    expect(card(saved, 'claude-cli')).toContain('aria-label="Use Claude Code as the default"')
    const parked = html(
      [row('claude-cli')],
      { lastClickedCli: 'claude-cli', cliConnected: { 'claude-cli': true } },
    )
    expect(parked).toContain('Connected')
    const blocked = html([row('claude-cli'), row('codex-cli')], { allowedProviders: ['codex-cli'] as unknown as null })
    expect(card(blocked, 'claude-cli')).toContain('Restricted by your organization')
    expect(card(blocked, 'claude-cli')).toContain('disabled=""')
  })

  it('holds Gemini off the switch and hides its install line', () => {
    const held = html([row('gemini-cli', { label: 'Gemini CLI' })])
    expect(card(held, 'gemini-cli')).toContain('Not available yet')
    expect(card(held, 'gemini-cli')).toContain('disabled=""')
    expect(card(held, 'gemini-cli')).not.toContain('How to install')
    const missing = html([row('gemini-cli', { label: 'Gemini CLI', installed: false, signedIn: false })])
    expect(card(missing, 'gemini-cli')).toContain('Not installed')
    expect(card(missing, 'gemini-cli')).not.toContain('How to install')
  })

  it('an empty sweep still offers the one button and Re-scan', () => {
    const page = html([])
    expect(page).toContain('Connect your AI CLIs')
    expect(page).toContain('Re-scan')
    expect(page).toContain('No signed-in AI tool found')
    expect(page).not.toContain('data-ai-cli')
  })
})
