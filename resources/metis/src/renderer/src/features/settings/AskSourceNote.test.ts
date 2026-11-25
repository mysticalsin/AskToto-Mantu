import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AskSourceNote } from './AskSourceNote'

const render = (cliConnected: Record<string, boolean>, lastClickedCli: 'claude-cli' | 'codex-cli' | null): string =>
  renderToStaticMarkup(createElement(AskSourceNote, { settings: { cliConnected, lastClickedCli }, patch: () => {} }))

describe('Settings > AI: where answers come from', () => {
  it('says answers come from the Claude Code login, with a switch to Codex when it is signed in too', () => {
    const html = render({ 'claude-cli': true, 'codex-cli': true }, 'claude-cli')
    expect(html).toContain('Answers come from your Claude Code login')
    expect(html).toMatch(/role="radiogroup"/)
    expect(html).toMatch(/aria-checked="true"[^>]*>Claude Code/)
    expect(html).not.toMatch(/disabled=""[^>]*>(Claude Code|Codex)/)
  })

  it('offers the other login greyed out when it is not signed in, and nothing at all with no CLI', () => {
    expect(render({ 'codex-cli': true }, 'codex-cli')).toMatch(/disabled=""[^>]*>Claude Code/)
    expect(render({}, null)).toBe('')
  })

  it('never mentions a key or an em dash', () => {
    const html = render({ 'claude-cli': true }, 'claude-cli')
    expect(html).not.toMatch(/API key|[\u2013\u2014]/)
  })
})
