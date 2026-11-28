import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { Bar, type BarProps } from './Bar'

/**
 * UX-10. DESIGN.md anti-slop: no drop shadow on text. The scrim on .aw-widget
 * is the contrast. These assertions fail while either text-shadow is present.
 * UX-15 owns the ask size: aw-ask-input is 14px at weight 500, and the expanded
 * class is 16px. The old 15px, 18px, and weight 450 tokens stay off this input.
 */

const SHEET = join(__dirname, '../styles/ask-widget.css')
const TEXT_SHADOW = /\btext-shadow\s*:/
const ASK = 'aria-label="Ask Métis anything"'

function props(overrides: Partial<BarProps> = {}): BarProps {
  return {
    value: '',
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onStop: vi.fn(),
    busy: false,
    listening: false,
    onToggleListen: vi.fn(),
    paused: false,
    onTogglePause: vi.fn(),
    onCapture: vi.fn(),
    capturing: false,
    captureAccel: '',
    onSettings: vi.fn(),
    onHistory: vi.fn(),
    onMinimize: vi.fn(),
    stealth: true,
    onToggleStealth: vi.fn(),
    startedAt: 0,
    panelOpen: false,
    onTogglePanel: vi.fn(),
    canTogglePanel: false,
    focusSignal: 0,
    mode: 'general',
    onSetMode: vi.fn(),
    onSpotlightRef: vi.fn(),
    ...overrides
  }
}

function cssRules(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
}

function ruleBody(css: string, selector: string): string {
  const at = css.indexOf(selector)
  expect(at, selector).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', at)
  expect(open).toBeGreaterThan(at)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    const ch = css[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  throw new Error(`unclosed rule ${selector}`)
}

function askInputSource(text: string): string {
  const source = text.replace(/\r\n/g, '\n')
  const start = source.indexOf('<input')
  expect(start).toBeGreaterThanOrEqual(0)
  const end = source.indexOf('/>', start)
  expect(end).toBeGreaterThan(start)
  const input = source.slice(start, end)
  expect(input).toContain(ASK)
  return input
}

function renderedAskInput(overrides: Partial<BarProps>): string {
  const html = renderToStaticMarkup(createElement(Bar, props(overrides)))
  const widgetAt = html.indexOf('aw-widget')
  const inputAt = html.indexOf(ASK)
  expect(widgetAt).toBeGreaterThanOrEqual(0)
  expect(inputAt).toBeGreaterThan(widgetAt)
  const input = new RegExp(`<input[^>]*${ASK}[^>]*>`).exec(html)?.[0] ?? ''
  expect(input).not.toBe('')
  return input
}

describe('ask widget text has no shadow (UX-10)', () => {
  it('keeps the scrim on .aw-widget and declares no text-shadow', () => {
    const raw = readFileSync(SHEET, 'utf8')
    const rules = cssRules(raw)
    const widget = ruleBody(rules, '.aw-widget {')
    expect(widget).toContain('var(--glass-scrim-bar)')
    expect(widget).toMatch(/\bbox-shadow\s*:/)
    expect(widget).toMatch(/backdrop-filter\s*:/)
    expect(widget).not.toMatch(TEXT_SHADOW)
    expect(widget).not.toMatch(/drop-shadow\s*\(/)
    expect(raw.replace(/\r\n/g, '\n')).not.toMatch(/\btext-shadow\b/)
    expect(cssRules(raw.replace(/\n/g, '\r\n'))).not.toMatch(TEXT_SHADOW)
  })

  it('declares no text-shadow in ask-widget.css, including reduced motion', () => {
    const rules = cssRules(readFileSync(SHEET, 'utf8'))
    const reduced = ruleBody(rules, '@media (prefers-reduced-motion: reduce)')
    expect(reduced).toContain('animation: none')
    expect(reduced).not.toMatch(TEXT_SHADOW)
    expect(rules).not.toMatch(TEXT_SHADOW)
    expect(rules).not.toMatch(/drop-shadow\s*\(/)
  })

  it('keeps text-shadow out of the ask input class for LF and CRLF source', () => {
    const text = readModuleSource(__dirname, './Bar').text
    for (const source of [text, text.replace(/\n/g, '\r\n')]) {
      const input = askInputSource(source)
      expect(input).not.toMatch(/\btext-shadow\b/)
      expect(input).not.toMatch(/textShadow/)
      expect(input).toContain('The .aw-widget scrim is what keeps this text readable.')
      expect(input).toContain('placeholder:text-[color:var(--color-ink-2)]')
      expect(input).toContain('caret-[var(--color-accent-2)]')
      expect(input).toContain("expanded ? 'aw-ask-input aw-ask-input--expanded' : 'aw-ask-input'")
      expect(input).not.toContain('text-[15px]')
      expect(input).not.toContain('text-[18px]')
      expect(input).not.toContain('font-[450]')
    }
  })

  it.each([
    ['empty idle', {}, 'Ask anything about your screen', false],
    ['blank value', { value: '   ' }, 'Ask anything about your screen', false],
    ['long value', { value: 'q'.repeat(400) }, 'Ask anything about your screen', false],
    ['markup value', { value: '<&"\'' }, 'Ask anything about your screen', false],
    ['listening', { listening: true }, 'Ask anything about the meeting', false],
    [
      'listening follow-up',
      { listening: true, hasAnswer: true },
      'Ask a follow-up about the meeting…',
      false
    ],
    ['follow-up', { hasAnswer: true }, 'Ask a follow-up…', false],
    ['expanded answer', { body: 'Noted.', hasAnswer: true }, 'Ask a follow-up…', true],
    ['busy', { busy: true, value: '' }, 'Ask anything about your screen', false],
    ['read only', { readOnlyInput: true }, 'Ask anything about your screen', false],
    ['paused', { listening: true, paused: true }, 'Ask anything about the meeting', false]
  ] as const)('rendered ask input (%s) has no text-shadow', (_name, overrides, placeholder, expanded) => {
    const input = renderedAskInput(overrides)
    const tokens = (input.match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean)
    expect(input).toContain(`placeholder="${placeholder}"`)
    expect(tokens).toContain('aw-ask-input')
    if (expanded) expect(tokens).toContain('aw-ask-input--expanded')
    else expect(tokens).not.toContain('aw-ask-input--expanded')
    expect(input).not.toMatch(/text-\[(?:15|18)px\]/)
    expect(input).not.toMatch(/font-\[450\]/)
    expect(input).not.toMatch(/\bglass/)
    expect(input).not.toMatch(/\btext-shadow\b/)
    expect(input).not.toMatch(/textShadow/)
    if ('readOnlyInput' in overrides && overrides.readOnlyInput) {
      expect(input).toMatch(/readonly=""/i)
    }
  })
})
