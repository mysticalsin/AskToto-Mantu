import { join } from 'node:path'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { Bar, type BarProps } from './Bar'

/**
 * UX-15. The ask field, answer markdown, toolbar gaps, and ask-row padding sit on the
 * scale (14 or 16, weight 500; markdown 13 or 14; spacing on 4px steps).
 * Persona vibe 9.5px and persona changes 10.5px stay in onboarding-scenes.css.
 * That sheet is frozen (owner 2026-11-27) and this contract does not read it.
 */

function readSheet(name: string): string {
  const text = ts.sys.readFile(join(__dirname, '../styles', name))
  if (text === undefined) throw new Error(`missing stylesheet ${name}`)
  return text.replace(/\r\n/g, '\n')
}

function declaration(css: string, header: string): string {
  const at = css.indexOf(header)
  if (at < 0) return ''
  const close = css.indexOf('}', at)
  if (close < 0) return ''
  return css.slice(at, close + 1)
}

function askClassExpr(source: string): string {
  const label = source.indexOf('aria-label="Ask Métis anything"')
  const classAt = source.indexOf('className={[', label)
  const end = source.indexOf('].join', classAt)
  if (label < 0 || classAt < 0 || end < 0) return ''
  return source.slice(classAt, end)
}

function inputTag(html: string): string {
  const label = html.indexOf('aria-label="Ask Métis anything"')
  const open = html.lastIndexOf('<input', label)
  const close = html.indexOf('>', label)
  if (label < 0 || open < 0 || close < 0) return ''
  return html.slice(open, close + 1)
}

function classTokens(tag: string): string[] {
  const match = /class="([^"]*)"/.exec(tag)
  return (match?.[1] ?? '').split(/\s+/).filter(Boolean)
}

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
    captureAccel: 'Ctrl+Enter',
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

function renderBar(overrides: Partial<BarProps> = {}): string {
  return renderToStaticMarkup(createElement(Bar, props(overrides)) as ReactElement)
}

describe('UX-15 ask field sits on 14px and 16px at weight 500', () => {
  const bar = readModuleSource(__dirname, './Bar').text.replace(/\r\n/g, '\n')
  const ask = readSheet('ask-widget.css')
  const expr = askClassExpr(bar)
  const rest = declaration(ask, '.aw-ask-input {')
  const expanded = declaration(ask, '.aw-ask-input--expanded {')

  it('points the input at one rest class and one expanded class', () => {
    expect(expr).toContain("expanded ? 'aw-ask-input aw-ask-input--expanded' : 'aw-ask-input'")
    expect(expr).not.toMatch(/text-\[(?:15|18)px\]/)
    expect(expr).not.toMatch(/font-\[450\]/)
    expect(expr).not.toMatch(/font-weight:\s*450/)
    expect(expr).not.toMatch(/9\.5px|10\.5px|13\.5px/)
    expect(expr).not.toMatch(/process\.platform|navigator\.platform|darwin|win32/)
    expect(expr).not.toMatch(/props\.value/)
  })

  it('sets 14px and weight 500 at rest, and 16px when expanded', () => {
    expect(rest).toMatch(/font-size:\s*14px;/)
    expect(rest).toMatch(/font-weight:\s*500;/)
    expect(rest).not.toMatch(/font-weight:\s*450/)
    expect(rest).not.toMatch(/font-size:\s*(?:9\.5|10\.5|13\.5|15|18)px/)
    expect(expanded).toMatch(/font-size:\s*16px;/)
    expect(expanded).not.toMatch(/font-weight:/)
    expect(ask.indexOf('.aw-ask-input--expanded {')).toBeGreaterThan(ask.indexOf('.aw-ask-input {'))
    expect(expanded).not.toMatch(/font-size:\s*(?:9\.5|10\.5|13\.5|15|18)px/)
    const reducedAsk = ask.slice(ask.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reducedAsk.length).toBeGreaterThan(0)
    expect(reducedAsk).not.toMatch(/font-size:/)
    expect(reducedAsk).not.toMatch(/\.aw-ask-input/)
    expect(ask).not.toMatch(/\btext-shadow\b/)
    const askBlocks = [...ask.matchAll(/\.aw-ask-input(?:--expanded)?\s*\{[^}]*\}/g)].map((match) => match[0])
    expect(askBlocks).toEqual([
      '.aw-ask-input {\n  font-size: 14px;\n  font-weight: 500;\n}',
      '.aw-ask-input--expanded {\n  font-size: 16px;\n}'
    ])
  })

  it('keeps that class for empty, whitespace, long, and marked-up values', () => {
    const samples = ['', '   ', '\n\t', 'C:\\Meetings\\Q4', 'Q4 <plan> & "north"', 'x'.repeat(4000)]
    for (const value of samples) {
      const tag = inputTag(renderBar({ value }))
      expect(classTokens(tag)).toContain('aw-ask-input')
      expect(classTokens(tag)).not.toContain('aw-ask-input--expanded')
      expect(tag).toContain('aria-label="Ask Métis anything"')
      expect(tag).not.toMatch(/text-\[(?:15|18)px\]|font-\[450\]/)
    }
  })

  it('does not expand type for a follow-up when no answer body is open', () => {
    const followUp = inputTag(renderBar({ hasAnswer: true, listening: true, value: '' }))
    expect(classTokens(followUp)).toEqual(expect.arrayContaining(['aw-ask-input']))
    expect(classTokens(followUp)).not.toContain('aw-ask-input--expanded')
    expect(followUp).toContain('placeholder="Ask a follow-up about the meeting')
  })

  it('uses the expanded class only when a body is open, including a whitespace body', () => {
    const open = inputTag(renderBar({ body: 'Answer', value: 'next' }))
    const blank = inputTag(renderBar({ body: ' ', value: '' }))
    const shut = inputTag(renderBar({ body: '', value: 'kept' }))
    expect(classTokens(open)).toEqual(expect.arrayContaining(['aw-ask-input', 'aw-ask-input--expanded']))
    expect(classTokens(blank)).toContain('aw-ask-input--expanded')
    expect(classTokens(shut)).not.toContain('aw-ask-input--expanded')
  })

  it('keeps the same type while read-only, busy, or listening', () => {
    const cases = [
      props({ readOnlyInput: true, value: 'demo line' }),
      props({ busy: true, value: '' }),
      props({ listening: true, busy: true, value: 'live' }),
      props({ body: 'Answer', readOnlyInput: true, busy: true, listening: true, value: '' })
    ]
    const tags = cases.map((item) => inputTag(renderBar(item)))
    expect(tags[0]).toContain('readonly')
    expect(classTokens(tags[0])).not.toContain('aw-ask-input--expanded')
    expect(classTokens(tags[1])).not.toContain('aw-ask-input--expanded')
    expect(classTokens(tags[2])).not.toContain('aw-ask-input--expanded')
    expect(classTokens(tags[3])).toContain('aw-ask-input--expanded')
    for (const tag of tags) expect(classTokens(tag)).toContain('aw-ask-input')
  })

  it('keeps the scrim contrast and refuses a placeholder shadow on LF and CRLF', () => {
    const text = readModuleSource(__dirname, './Bar').text
    for (const source of [text, text.replace(/\n/g, '\r\n')]) {
      const expr = askClassExpr(source.replace(/\r\n/g, '\n'))
      expect(expr).toContain('The .aw-widget scrim is what keeps this text readable.')
      expect(expr).toContain('placeholder:text-[color:var(--color-ink-2)]')
      expect(expr).toContain('caret-[var(--color-accent-2)]')
      expect(expr).toContain("expanded ? 'aw-ask-input aw-ask-input--expanded' : 'aw-ask-input'")
      expect(expr).not.toMatch(/\btext-shadow\b/)
      expect(expr).not.toMatch(/textShadow/)
      expect(expr).not.toMatch(/text-\[(?:15|18)px\]/)
      expect(expr).not.toMatch(/font-\[450\]/)
      expect(expr).not.toMatch(/<<<<<<<|>>>>>>>/)
    }
  })

  it('keeps rest type when paused, capturing, visible, or the body is empty', () => {
    const cases: Partial<BarProps>[] = [
      { listening: true, paused: true, value: '' },
      { capturing: true, value: 'note' },
      { stealth: false, value: '' },
      { body: '', value: 'kept' },
      { body: 0, value: '' },
      { body: false, value: '' },
      { body: null, value: '' },
      { value: ' \n ' },
      { value: '👋 café' },
      { value: '\\\\server\\share' },
      { panelOpen: true, focusSignal: 4, value: '' }
    ]
    for (const item of cases) {
      const tag = inputTag(renderBar(item))
      expect(classTokens(tag), JSON.stringify(item)).toContain('aw-ask-input')
      expect(classTokens(tag), JSON.stringify(item)).not.toContain('aw-ask-input--expanded')
      expect(tag, JSON.stringify(item)).not.toMatch(/\btext-shadow\b|text-\[(?:15|18)px\]|font-\[450\]/)
      expect(classTokens(tag)).toContain('focus-ring')
    }
  })

  it('expands type for a node body, a zero digit, and a newline body', () => {
    const tags = [
      inputTag(renderBar({ body: createElement('p', null, 'Noted'), value: '' })),
      inputTag(renderBar({ body: '0', value: '' })),
      inputTag(renderBar({ body: '\n', value: '' })),
      inputTag(renderBar({ body: '\t ', value: 'next' }))
    ]
    for (const tag of tags) {
      expect(classTokens(tag)).toEqual(
        expect.arrayContaining(['aw-ask-input', 'aw-ask-input--expanded', 'focus-ring'])
      )
      expect(tag).not.toMatch(/text-\[(?:15|18)px\]|font-\[450\]|\btext-shadow\b/)
    }
  })
})

describe('UX-15 markdown and spacing sit on the scale', () => {
  const bar = readModuleSource(__dirname, './Bar').text.replace(/\r\n/g, '\n')
  const ask = readSheet('ask-widget.css')
  const motion = readSheet('overlay-motion.css')
  const markdown = motion.slice(
    motion.indexOf('/* markdown surface'),
    motion.indexOf('/* Luxury agent status')
  )

  it('sets markdown prose to 14px and code and tables to 13px', () => {
    const sizes = [...markdown.matchAll(/font-size:\s*([^;]+);/g)].map((match) => match[1]?.trim())
    expect(sizes).toEqual(['14px', '0.9em', '13px', '13px'])
    expect(markdown).not.toMatch(/9\.5px|10\.5px|12\.5px|13\.5px|15px|18px/)
    expect(markdown).not.toMatch(/font-weight:\s*450/)
    const reduced = motion.slice(motion.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced.length).toBeGreaterThan(0)
    expect(reduced).not.toMatch(/font-size:/)
    expect(reduced).not.toMatch(/\.aw-ask-input/)
  })

  it('uses 8px between toolbar groups and 4px between actions', () => {
    const toolbar = declaration(ask, '.aw-toolbar {')
    const actions = declaration(ask, '.aw-toolbar__actions {')
    expect(toolbar).toMatch(/gap:\s*8px;/)
    expect(actions).toMatch(/gap:\s*4px;/)
    expect(toolbar).not.toMatch(/gap:\s*(?:6|10)px/)
    expect(actions).not.toMatch(/gap:\s*(?:6|10)px/)
    const narrow = declaration(ask, '@container aw-toolbar (max-width: 720px)')
    expect(narrow).not.toMatch(/gap:\s*(?:6|10)px/)
    expect(narrow).not.toMatch(/font-size:\s*(?:9\.5|10\.5|13\.5|15|18)px/)
  })

  it('pads the ask row by 4px at rest and 12px when expanded', () => {
    expect(bar).toContain('paddingTop: expanded ? 12 : 4, paddingBottom: expanded ? 12 : 4')
    expect(bar).not.toContain('paddingTop: expanded ? 11 : 5')
    expect(bar).not.toMatch(/padding(?:Top|Bottom):\s*expanded \? 11 : 5/)
    const shut = renderBar()
    const open = renderBar({ body: 'Answer' })
    expect(shut).toMatch(/padding-top:\s*4px/)
    expect(shut).toMatch(/padding-bottom:\s*4px/)
    expect(shut).not.toMatch(/padding-top:\s*(?:5|11)px/)
    expect(open).toMatch(/padding-top:\s*12px/)
    expect(open).toMatch(/padding-bottom:\s*12px/)
    expect(open).not.toMatch(/padding-top:\s*11px/)
  })
})
