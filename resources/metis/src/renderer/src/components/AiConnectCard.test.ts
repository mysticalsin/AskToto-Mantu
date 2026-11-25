import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard, rowsToShow } from './AiConnectCard'

const f = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key,
  installed: true,
  signedIn: true,
  askProvider: key === 'grok-cli' || key === 'dust-cli' ? null : (key as AiCliFound['askProvider']),
  installHow: 'x',
  ...over
})
const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] }

describe('AiConnectCard', () => {
  it('is ONE "Connect your AI" button, and never separate Claude Code or Codex connect buttons', () => {
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = renderToStaticMarkup(
        createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant })
      )
      expect([...html.matchAll(/<button/g)]).toHaveLength(1)
      expect(html).toContain('Connect your AI')
      expect(html).not.toMatch(/Connect (Claude Code|Codex)/)
    }
  })

  it('uses the app palette tokens only (no off-brand colours), with an accent selected state', () => {
    const src = (variant: 'settings' | 'onboarding') =>
      renderToStaticMarkup(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant }))
    expect(src('onboarding')).toContain('var(--color-accent)')
    expect(src('settings')).toContain('var(--cl-primary)')
    expect(src('onboarding') + src('settings')).not.toMatch(
      /#[0-9a-fA-F]{3,6}|rgb\(|bg-(blue|green|red|orange|emerald|sky)-/
    )
  })

  it('onboarding lists only what is installed, or the options when nothing is; Settings lists every usable tool', () => {
    const all = [
      f('claude-cli'),
      f('codex-cli', { installed: false, signedIn: false }),
      f('grok-cli'),
      f('dust-cli', { installed: false })
    ]
    expect(rowsToShow(all, 'onboarding').map((x) => x.key)).toEqual(['claude-cli', 'grok-cli'])
    expect(rowsToShow(all, 'settings').map((x) => x.key)).toEqual(['claude-cli', 'codex-cli', 'grok-cli'])
    const none = [
      f('claude-cli', { installed: false }),
      f('codex-cli', { installed: false }),
      f('grok-cli', { installed: false })
    ]
    expect(rowsToShow(none, 'onboarding').map((x) => x.key)).toEqual(['claude-cli', 'codex-cli'])
  })
})
