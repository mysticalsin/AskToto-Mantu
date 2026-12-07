import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AI_CLI_TOOLS, type AiCliFound, type AiCliKey } from '@shared/ai-clis'
import * as AiConnect from './AiConnectCard'

const { AiConnectCard } = AiConnect

const f = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => {
  const tool = AI_CLI_TOOLS.find((item) => item.key === key)
  return {
    key,
    label: tool?.label ?? key,
    installed: true,
    signedIn: true,
    askProvider: tool?.askProvider ?? null,
    installHow: 'x',
    ...over
  }
}

const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] as string[] }
const DETECT_ONLY = 'Found. Not used for answers yet.'
const CLI_VARS = {
  'claude-cli': '--color-cli-claude',
  'codex-cli': '--color-cli-codex',
  'gemini-cli': '--color-cli-gemini',
  'cursor-cli': '--color-cli-cursor',
  'grok-cli': '--color-cli-grok',
  'dust-cli': '--color-cli-dust'
} as const

type CardSettings = {
  lastClickedCli: string | null
  cliConnected: Record<string, boolean>
  allowedProviders: string[] | null
  managedKeys: string[]
}

function connectHtml(
  found: AiCliFound[],
  over: Partial<CardSettings> = {},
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

function cliRow(html: string, key: string): string {
  const match = html.match(new RegExp(`<li[^>]*data-ai-cli="${key}"[\\s\\S]*?</li>`))
  expect(match, key).toBeTruthy()
  return match?.[0] ?? ''
}

function paint(key: AiCliKey): string {
  const cliColor = (AiConnect as { cliColor?: (id: AiCliKey) => string }).cliColor
  expect(typeof cliColor).toBe('function')
  return cliColor!(key)
}

const SIX: AiCliFound[] = (Object.keys(CLI_VARS) as AiCliKey[]).map((key) => f(key))

describe('Connect your AI palette and detect-only rows', () => {
  it('gives each of the six tools its own colour on the onboarding border and the dot', () => {
    for (const variant of ['onboarding'] as const) {
      const html = connectHtml(SIX, {}, variant)
      const seen = new Set<string>()
      for (const [key, variable] of Object.entries(CLI_VARS)) {
        const row = cliRow(html, key)
        const uses = row.match(new RegExp(`var\\(${variable}\\)`, 'g')) ?? []
        expect(uses.length, `${variant} ${key}`).toBeGreaterThanOrEqual(2)
        expect(paint(key as AiCliKey)).toBe(`var(${variable})`)
        expect(row).toContain('data-cli-dot')
        expect(row).toContain('aria-hidden="true"')
        seen.add(variable)
      }
      expect(seen.size).toBe(6)
    }
  })

  it('shows Cursor and Dust sign-in and offers them no Use', () => {
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = connectHtml(SIX, {}, variant)
      for (const key of ['cursor-cli', 'dust-cli'] as const) {
        const row = cliRow(html, key)
        expect(row, `${variant} ${key}`).toContain('Connected')
        expect(row, `${variant} ${key}`).not.toContain(DETECT_ONLY)
        expect(row, `${variant} ${key}`).not.toMatch(/>\s*Use\s*</)
        expect(row, `${variant} ${key}`).not.toContain('Signed in, not used for answers')
      }
      const grok = cliRow(html, 'grok-cli')
      expect(grok, variant).toContain(DETECT_ONLY)
      expect(grok, variant).not.toMatch(/>\s*Use\s*</)
      const claude = cliRow(html, 'claude-cli')
      expect(claude, variant).toContain('Connected')
      expect(claude, variant).not.toMatch(/>\s*Use\s*</)
      expect(claude, variant).not.toContain(DETECT_ONLY)
      const codex = cliRow(html, 'codex-cli')
      if (variant === 'onboarding') expect(codex, variant).toMatch(/>\s*Use\s*</)
      else expect(codex, variant).toContain('role="switch"')
      expect(codex, variant).toContain('aria-label="Use Codex as the default"')
      expect(codex, variant).not.toContain(DETECT_ONLY)
      const gemini = cliRow(html, 'gemini-cli')
      expect(gemini, variant).toContain('Not available yet')
      expect(gemini, variant).not.toContain(DETECT_ONLY)
      expect(gemini, variant).not.toMatch(/>\s*Use\s*</)
    }
  })

  it('keeps the ready dot on the selected answering tool, and restricted rows readable', () => {
    const ready = connectHtml(SIX, { lastClickedCli: 'claude-cli', cliConnected: { 'claude-cli': true } })
    const claude = cliRow(ready, 'claude-cli')
    expect(claude).toContain('Connected')
    expect(claude).toContain('data-ready="true"')
    expect(claude).toContain('aria-hidden="true"')
    expect(claude).toContain('var(--cl-primary)')
    expect(claude).not.toContain('var(--color-cli-claude)')
    expect(claude).toContain('var(--cl-foreground)')
    expect(claude).not.toMatch(/>\s*Use\s*</)

    const restricted = connectHtml(SIX, { allowedProviders: ['codex-cli'] })
    const blocked = cliRow(restricted, 'claude-cli')
    expect(blocked).toContain('Restricted by your organization')
    expect(blocked).toContain('var(--cl-primary)')
    expect(blocked).not.toContain('var(--color-cli-claude)')
    expect(blocked).toContain('var(--cl-foreground)')
    expect(blocked).not.toContain(DETECT_ONLY)
    expect(blocked).not.toMatch(/>\s*Use\s*</)
    const gemini = cliRow(restricted, 'gemini-cli')
    expect(gemini).toContain('Not available yet')
    expect(gemini).not.toContain('Restricted by your organization')

    const managed = connectHtml(SIX, { managedKeys: ['provider'] })
    expect(managed).toContain('Managed by your organization.')
    const dust = cliRow(managed, 'dust-cli')
    expect(dust).toContain('Connected')
    expect(dust).not.toContain(DETECT_ONLY)
    expect(dust).toContain('var(--cl-primary)')
    expect(dust).not.toContain('var(--color-cli-dust)')
    expect(dust).toContain('var(--cl-muted-foreground)')
    expect(dust).not.toMatch(/>\s*Use\s*</)
  })

  it('a signed-out Cursor says Not signed in, and an unconfirmed one stays unused for answers', () => {
    const signedOut = cliRow(connectHtml([f('cursor-cli', { signedIn: false })]), 'cursor-cli')
    expect(signedOut).toContain('Found, sign-in needed')
    expect(signedOut).not.toContain(DETECT_ONLY)
    expect(signedOut).not.toMatch(/>\s*Use\s*</)

    const unknown = cliRow(connectHtml([f('cursor-cli', { signedIn: null })]), 'cursor-cli')
    expect(unknown).toContain(DETECT_ONLY)
    expect(unknown).not.toContain('Not signed in')
    expect(unknown).not.toContain('Sign-in not confirmed')
    expect(unknown).not.toMatch(/>\s*Use\s*</)
    expect(unknown).not.toMatch(/>Found<\/span>/)
  })

  it('renders Cursor Connected and Dust Not signed in, with no Use button', () => {
    const html = connectHtml([f('cursor-cli', { signedIn: true }), f('dust-cli', { signedIn: false })])
    const cursor = cliRow(html, 'cursor-cli')
    const dust = cliRow(html, 'dust-cli')
    expect(cursor).toContain('Connected')
    expect(cursor).not.toContain('Found. Not used for answers yet.')
    expect(cursor).not.toMatch(/>\s*Use\s*</)
    expect(dust).toContain('Found, sign-in needed')
    expect(dust).not.toContain('Found. Not used for answers yet.')
    expect(dust).not.toMatch(/>\s*Use\s*</)
    expect(html).not.toContain('No signed-in AI tool found')
  })

  it('keeps sign-in copy on tools that can answer', () => {
    const html = connectHtml([f('claude-cli', { signedIn: false }), f('codex-cli', { signedIn: null })])
    const signedOut = cliRow(html, 'claude-cli')
    expect(signedOut).toContain('Found, sign-in needed')
    expect(signedOut).not.toContain(DETECT_ONLY)
    expect(signedOut).toContain('var(--cl-primary)')
    const unconfirmed = cliRow(html, 'codex-cli')
    expect(unconfirmed).toContain('Sign-in not confirmed')
    expect(unconfirmed).not.toContain(DETECT_ONLY)
    expect(unconfirmed).toContain('var(--cl-primary)')
  })

  it('still offers How to install when an answering tool is missing', () => {
    const html = connectHtml([f('codex-cli', { installed: false, signedIn: false })])
    const row = cliRow(html, 'codex-cli')
    expect(row).toContain('Not installed')
    expect(row).toContain('How to install')
    expect(row).not.toContain(DETECT_ONLY)
    expect(row).not.toMatch(/>\s*Use\s*</)
    expect(row).toContain('var(--cl-primary)')
  })

  it('keeps a held Gemini row unavailable, including when it was selected or the binary is missing', () => {
    const selected = connectHtml([f('gemini-cli')], {
      lastClickedCli: 'gemini-cli',
      cliConnected: { 'gemini-cli': true }
    })
    const held = cliRow(selected, 'gemini-cli')
    expect(held).toContain('Not available yet')
    expect(held).not.toContain('Ready')
    expect(held).not.toContain('data-ready="true"')
    expect(held).not.toMatch(/>\s*Use\s*</)
    expect(held).not.toContain(DETECT_ONLY)
    expect(held).toContain('var(--cl-primary)')

    const missing = connectHtml([f('gemini-cli', { installed: false, signedIn: false })], {}, 'onboarding')
    const row = cliRow(missing, 'gemini-cli')
    expect(row).toContain('Not installed')
    expect(row).not.toContain('Not available yet')
    expect(row).not.toContain('How to install')
    expect(row).not.toMatch(/>\s*Use\s*</)
    expect(row).toContain('var(--color-cli-gemini)')
  })

  it('an empty allowlist restricts answering tools and leaves detect-only rows unchanged', () => {
    const html = connectHtml(SIX, { allowedProviders: [] })
    const claude = cliRow(html, 'claude-cli')
    expect(claude).toContain('Restricted by your organization')
    expect(claude).not.toMatch(/>\s*Use\s*</)
    expect(claude).toContain('var(--cl-primary)')
    const dust = cliRow(html, 'dust-cli')
    expect(dust).toContain('Connected')
    expect(dust).not.toContain(DETECT_ONLY)
    expect(dust).not.toContain('Restricted by your organization')
    expect(dust).not.toMatch(/>\s*Use\s*</)
  })
})
