import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Bar, type BarProps } from './Bar'

const SHOW = 'Show the live transcript'
const HIDE = 'Hide the live transcript'
const COPY = 'Transcript'

const css = readFileSync(join(__dirname, '../styles/ask-widget.css'), 'utf8').replace(/\r\n/g, '\n')

function props(overrides: Partial<BarProps> = {}): BarProps {
  return {
    value: '',
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onStop: vi.fn(),
    busy: false,
    listening: true,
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

function markup(overrides: Partial<BarProps> = {}): string {
  return renderToStaticMarkup(<Bar {...props(overrides)} />)
}

type TranscriptButton = { open: string; inner: string }

function transcriptButtons(html: string): TranscriptButton[] {
  const re = /<button\b(?=[^>]*\bdata-bar-transcript\b)[^>]*>[\s\S]*?<\/button>/g
  return [...html.matchAll(re)].map((match) => {
    const full = match[0]
    const end = full.indexOf('>') + 1
    return { open: full.slice(0, end), inner: full.slice(end, -'</button>'.length) }
  })
}

function attr(open: string, name: string): string | null {
  const found = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(open)
  return found?.[1] ?? null
}

function copySpan(inner: string): string {
  return /<span\b[^>]*\baw-toolbar__transcript-copy\b[^>]*>/.exec(inner)?.[0] ?? ''
}

function copyText(inner: string): string {
  const text = /<span\b[^>]*\baw-toolbar__transcript-copy\b[^>]*>([^<]*)<\/span>/.exec(inner)
  return text?.[1] ?? ''
}

/**
 * Accname for this button. An aria-label is the name. Copy with display:none is not a name.
 * The title tooltip is not a name: a title fallback is what fails once the word is hidden.
 */
function accessibleName(open: string, copyDisplay: 'none' | 'inline', text: string): string {
  if (attr(open, 'aria-labelledby')) return ''
  const aria = attr(open, 'aria-label')
  if (aria !== null && aria.trim() !== '') return aria
  if (copyDisplay === 'inline') return text.trim()
  return ''
}

function expectNamed(html: string, expected: string, copyDisplay: 'none' | 'inline'): void {
  const buttons = transcriptButtons(html)
  expect(buttons).toHaveLength(1)
  const button = buttons[0]
  expect(copyText(button.inner)).toBe(COPY)
  expect(copySpan(button.inner)).not.toMatch(/\baria-label=/)
  expect(attr(button.open, 'title')).toBe(expected)
  expect(attr(button.open, 'aria-label')).toBe(expected)
  expect(accessibleName(button.open, copyDisplay, copyText(button.inner))).toBe(expected)
  expect(button.open).toMatch(/\btype="button"/)
  expect(button.open).not.toMatch(/\bdisabled\b/)
  expect(button.open).not.toMatch(/\baria-hidden=/)
  expect(button.open).not.toMatch(/\bhidden(?:=""|\b)/)
  const svg = /<svg\b[^>]*>/.exec(button.inner)?.[0] ?? ''
  expect(svg).toMatch(/\baria-hidden="true"/)
}

function blockAt(text: string, start: number): string {
  const open = text.indexOf('{', start)
  expect(open).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  throw new Error('unclosed css block')
}

describe('Bar transcript button keeps its name when the word hides', () => {
  it('uses the show aria-label when the panel is closed and the word is display none', () => {
    expectNamed(markup({ transcriptShown: false }), SHOW, 'none')
  })

  it('uses the hide aria-label when the panel is open and the word is display none', () => {
    expectNamed(markup({ transcriptShown: true }), HIDE, 'none')
  })

  it('treats an omitted shown flag as show', () => {
    expectNamed(markup(), SHOW, 'none')
  })

  it('keeps the aria-label when the row is wide enough to show the word', () => {
    expectNamed(markup({ transcriptShown: false }), SHOW, 'inline')
    expectNamed(markup({ transcriptShown: true }), HIDE, 'inline')
  })

  it('does not let a second render reuse the other state name', () => {
    const closed = markup({ transcriptShown: false })
    const open = markup({ transcriptShown: true })
    expectNamed(closed, SHOW, 'none')
    expectNamed(open, HIDE, 'none')
    expect(transcriptButtons(closed)[0] && attr(transcriptButtons(closed)[0].open, 'aria-label')).not.toBe(HIDE)
  })

  it('keeps the name while recording is paused', () => {
    expectNamed(markup({ paused: true, transcriptShown: false, pausedMs: 1500, pausedAt: 10 }), SHOW, 'none')
  })

  it('keeps the name when the click handler, ask text, and capture shortcut are empty', () => {
    expectNamed(
      markup({
        onTranscript: undefined,
        transcriptShown: false,
        value: '',
        captureAccel: '',
        busy: false
      }),
      SHOW,
      'none'
    )
  })

  it('keeps the name beside a live recognizer status and a long capture shortcut', () => {
    const html = markup({
      transcriptShown: true,
      captureAccel: 'Ctrl+Shift+S',
      recognizerStatus: {
        engine: 'whisper',
        model: 'whisper-base',
        languageMode: 'detecting',
        language: null,
        requestedLanguage: null
      }
    })
    expectNamed(html, HIDE, 'none')
    const name = attr(transcriptButtons(html)[0].open, 'aria-label')
    expect(name).not.toContain('whisper')
    expect(name).not.toContain('Ctrl')
  })

  it('keeps the name in a tight listening layout', () => {
    expectNamed(
      markup({
        transcriptShown: false,
        canMinimize: false,
        panelOpen: true,
        canTogglePanel: true,
        paused: true,
        busy: true,
        value: '   ',
        body: 'slot'
      }),
      SHOW,
      'none'
    )
  })

  it('leaves the idle bar without a transcript button', () => {
    const idle = renderToStaticMarkup(<Bar {...props({ listening: false })} />)
    expect(transcriptButtons(idle)).toHaveLength(0)
    expect(idle).not.toContain(SHOW)
    expect(idle).not.toContain(HIDE)
    expectNamed(markup({ listening: true, transcriptShown: false }), SHOW, 'none')
  })

  it('hides only the copy below 720px, not for reduced motion, and still names the button', () => {
    const marker = '@container aw-toolbar (max-width: 720px)'
    const at = css.indexOf(marker)
    expect(at).toBeGreaterThanOrEqual(0)
    const query = blockAt(css, at)
    expect(query).toMatch(/\.aw-toolbar__transcript-copy\s*\{[^}]*display:\s*none\s*;/)
    expect(query).not.toMatch(/\.aw-toolbar__transcript\s*\{/)
    const unscoped = /\.aw-toolbar__transcript-copy\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(unscoped).toMatch(/display:\s*inline\s*;/)
    const reducedAt = css.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(reducedAt).toBeGreaterThanOrEqual(0)
    expect(blockAt(css, reducedAt)).not.toContain('transcript')
    expectNamed(markup({ transcriptShown: false }), SHOW, 'none')
  })
})
