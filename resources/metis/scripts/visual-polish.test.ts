/**
 * Visual polish foundation (METIS-VISUAL-POLISH-FOUNDATION).
 *
 * Reads stylesheets as text. Asserts the type tokens, the polish.css import, the
 * reduced-transparency block, the 800-line guard, and that the five kept effects
 * are still present. Tony (card t1852s7623) kept those five; this file fails if a
 * later edit removes or weakens them.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { visualStateClass, visualStateNames } from '../src/renderer/src/lib/visual-state'

const repo = resolve(__dirname, '..')
const renderer = join(repo, 'src/renderer/src')

function read(rel: string): string {
  return readFileSync(join(repo, rel), 'utf8').replace(/\r\n/g, '\n')
}

function lineCount(text: string): number {
  return text.replace(/\n$/, '').split('\n').length
}

function blockAfter(text: string, start: string, end: string): string {
  const at = text.indexOf(start)
  expect(at, start).toBeGreaterThanOrEqual(0)
  const rest = text.slice(at)
  const close = rest.indexOf(end, start.length)
  expect(close, `${start} … ${end}`).toBeGreaterThan(0)
  return rest.slice(0, close)
}

const TYPE_TOKENS: Record<string, string> = {
  '--text-caption': '11px',
  '--text-label': '12px',
  '--text-body': '13px',
  '--text-title': '15px',
  '--text-display': '28px',
  '--text-section': '20px'
}

/** Files already at or over 800 lines. A visual edit must not add a line to any of them. */
const FROZEN_OVER_800: Record<string, number> = {
  'src/renderer/src/App.tsx': 4556,
  'src/renderer/src/lib/listen.ts': 2936,
  'src/renderer/src/components/Review.tsx': 1754,
  'src/renderer/src/features/settings/AiSection.tsx': 1669,
  'src/renderer/src/components/OnboardingExperience.tsx': 1547,
  'src/renderer/src/components/BrainView.tsx': 1229,
  'src/renderer/src/features/settings/SettingsRoot.tsx': 961,
  'src/renderer/src/components/Bar.tsx': 942,
  'src/renderer/src/components/RecallView.tsx': 931,
  'src/renderer/src/features/settings/DustSetup.tsx': 911,
  'src/renderer/src/components/BrainRecordPage.tsx': 810,
  'src/renderer/src/lib/listen.stop-drain.test.ts': 3500,
  'src/renderer/src/app-recap-lifecycle.test.ts': 2702,
  'src/renderer/src/lib/cloud-speech-controller.test.ts': 2052,
  'src/renderer/src/lib/use-command-mic.test.ts': 1365,
  'src/renderer/src/state.useAsk.test.ts': 979,
  'src/renderer/src/features/settings/dust-setup.stale.test.tsx': 912,
  'src/renderer/src/lib/vad.test.ts': 905,
  'src/renderer/src/components/RightEdgeSidecar.test.tsx': 852
}

const TRANSPARENCY_FILLS = [
  '--glass-fill: rgb(34 14 60 / 0.96);',
  '--glass-fill-elevated: rgb(42 20 72 / 0.96);',
  '--glass-fill-strong: rgb(28 11 52 / 0.96);',
  '--glass-scrim-bar: rgb(13 4 28 / 0.96);',
  '--glass-fill-listening: rgb(20 8 40 / 0.96);',
  '--glass-fill-strong-listening: rgb(16 6 34 / 0.96);'
]

const POLISH_CLASSES = [
  '.type-caption',
  '.type-label',
  '.type-body',
  '.type-title',
  '.type-display',
  '.stack-8',
  '.stack-16',
  '.inline-8',
  '.surface-bar',
  '.surface-panel',
  '.surface-card',
  '.state-empty',
  '.state-loading',
  '.state-error'
]

describe('visual polish tokens', () => {
  const tokens = read('src/renderer/src/tokens.css')

  it('names the type scale as size aliases and nothing else', () => {
    for (const [name, value] of Object.entries(TYPE_TOKENS)) {
      expect(tokens).toMatch(new RegExp(`${name}:\\s*${value};`))
    }
    const declared = [...tokens.matchAll(/--text-[\w-]+:\s*([^;]+);/g)].map((match) => match[1].trim())
    expect(declared.length).toBe(Object.keys(TYPE_TOKENS).length)
    for (const value of declared) {
      expect(value).toMatch(/^\d+px$/)
      expect(Object.values(TYPE_TOKENS)).toContain(value)
      expect(value).not.toMatch(/#|rgb|hsl/)
    }
  })

  it('flattens glass to the existing contrast triples when transparency is reduced', () => {
    const block = blockAfter(tokens, '@media (prefers-reduced-transparency: reduce)', '@media (forced-colors: active)')
    for (const fill of TRANSPARENCY_FILLS) {
      expect(block).toContain(fill)
    }
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    const contrast = blockAfter(
      tokens,
      '@media (prefers-contrast: more)',
      '@media (prefers-reduced-transparency: reduce)'
    )
    for (const fill of TRANSPARENCY_FILLS) {
      expect(contrast).toContain(fill)
    }
  })
})

describe('polish.css component layer', () => {
  const entry = read('src/renderer/src/styles.css')

  it('is imported once from styles.css', () => {
    const imports = entry.match(/^@import '\.\/styles\/polish\.css';$/gm) ?? []
    expect(imports).toEqual(["@import './styles/polish.css';"])
  })

  it('defines the type, stack, surface and state classes under 800 lines', () => {
    const polish = read('src/renderer/src/styles/polish.css')
    expect(lineCount(polish)).toBeLessThanOrEqual(800)
    expect(lineCount(polish)).toBeGreaterThan(0)
    for (const selector of POLISH_CLASSES) {
      expect(polish).toContain(`${selector} {`)
    }
    expect(polish).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(polish).not.toMatch(/--ease-bounce/)
    expect(polish).not.toMatch(/(?:^|[^\d])(?:6|7|9|10)px\b/)
    expect(polish).not.toMatch(/--(?:color|cl|aw|pass|glass|space|radius|shadow|blur)-[\w-]+\s*:/)
  })

  it('drops blur on glass and the ask widget when transparency is reduced', () => {
    const polish = read('src/renderer/src/styles/polish.css')
    const block = blockAfter(polish, '@media (prefers-reduced-transparency: reduce)', '/* end reduced-transparency */')
    expect(block).toMatch(/\.glass\s*,\s*\.glass-strong\s*,\s*\.aw-widget/)
    expect(block).toMatch(/backdrop-filter:\s*none/)
    expect(block).toMatch(/-webkit-backdrop-filter:\s*none/)
  })
})

describe('800-line guard', () => {
  it('does not let a file already at 800 lines grow', () => {
    for (const [rel, frozen] of Object.entries(FROZEN_OVER_800)) {
      expect(frozen).toBeGreaterThanOrEqual(800)
      expect(lineCount(read(rel)), rel).toBeLessThanOrEqual(frozen)
    }
  })

  it('keeps every stylesheet this work may touch under 800 lines', () => {
    const touched = [
      'src/renderer/src/tokens.css',
      'src/renderer/src/styles.css',
      'src/renderer/src/styles/polish.css',
      'src/renderer/src/styles/base.css',
      'src/renderer/src/styles/ask-widget.css',
      'src/renderer/src/styles/effects.css',
      'src/renderer/src/styles/orb.css',
      'src/renderer/src/styles/overlay-chrome.css',
      'src/renderer/src/styles/overlay-motion.css',
      'src/renderer/src/styles/task-cards.css',
      'src/renderer/src/styles/coach-card.css',
      'src/renderer/src/styles/voice-actions.css',
      'src/renderer/src/styles/right-edge-sidecar.css',
      'src/renderer/src/styles/onboarding-stage.css',
      'src/renderer/src/styles/onboarding-scenes.css',
      'src/renderer/src/styles/panel-loading.css',
      'src/renderer/src/home/home.css',
      'src/renderer/src/components/Copilot.tsx',
      'src/renderer/src/home/HomeApp.tsx'
    ]
    for (const rel of touched) {
      expect(lineCount(read(rel)), rel).toBeLessThanOrEqual(800)
    }
  })
})

describe('five kept effects', () => {
  const effects = read('src/renderer/src/styles/effects.css')
  const ask = read('src/renderer/src/styles/ask-widget.css')
  const base = read('src/renderer/src/styles/base.css')

  it('keeps the spinning rainbow conic gradient on .rainbow-ring', () => {
    const ring = blockAfter(effects, '.rainbow-ring::before {', '.glass-chip.rainbow-ring::before')
    expect(ring).toContain('background: conic-gradient(')
    expect(ring).toContain('from var(--rainbow-angle)')
    for (const stop of ['#ff3b30', '#ff9500', '#34c759', '#32ade6', '#007aff', '#af52de', '#ff2d55']) {
      expect(ring).toContain(stop)
    }
    expect(ring).toContain('animation: cl-rainbow-spin 2.6s linear infinite')
    expect(effects).toContain('@keyframes cl-rainbow-spin')
    const chip = blockAfter(effects, '.glass-chip.rainbow-ring {', '.aw-hidden-rainbow {')
    expect(chip).toContain('conic-gradient(')
  })

  it('keeps the peek badge and the pulsing glyph', () => {
    expect(ask).toContain('.overlay-peek__badge {')
    const badge = blockAfter(ask, '.overlay-peek__badge {', '.overlay-peek__label {')
    expect(badge).toMatch(/font-size:\s*9px/)
    expect(ask).toContain('.overlay-peek__glyph--pulse {')
    const pulse = blockAfter(ask, '.overlay-peek__glyph--pulse {', '.overlay-peek__badge {')
    expect(pulse).toContain('animation: overlay-peek-pulse 1.6s ease-in-out infinite')
    expect(ask).toContain('@keyframes overlay-peek-pulse')
  })

  it('keeps the breathing halo on the hidden-from-sharing rim', () => {
    expect(effects).toContain('animation: aw-hidden-breathe 4.2s step-end infinite')
    const frames = blockAfter(effects, '@keyframes aw-hidden-breathe', '@media (prefers-reduced-motion: reduce)')
    expect(frames).toContain('opacity: 0.82')
    expect(frames).toContain('opacity: 1;')
    expect(frames.match(/opacity:/g)?.length ?? 0).toBeGreaterThanOrEqual(48)
  })

  it('keeps the voice-line text-shadow on .glass', () => {
    const glass = blockAfter(base, '.glass {', '.glass-strong {')
    expect(glass).toContain('text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);')
    const strong = blockAfter(base, '.glass-strong {', '.glass-chip {')
    expect(strong).toContain('text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);')
  })

  it('keeps the purple 50px glow on .aw-widget', () => {
    const widget = blockAfter(ask, '.aw-widget {', '.aw-toolbar {')
    expect(widget).toContain('0 0 50px -14px var(--color-accent-glow)')
  })
})

describe('visual state map', () => {
  const polish = read('src/renderer/src/styles/polish.css')
  const effects = read('src/renderer/src/styles/effects.css')
  const tokens = read('src/renderer/src/tokens.css')

  it('names each visual state with one class token', () => {
    expect(visualStateNames()).toEqual(['busy', 'hiddenFromSharing', 'listening', 'empty', 'loading', 'error'])
    for (const name of visualStateNames()) {
      const token = visualStateClass[name]
      expect(token).toMatch(/^[a-z0-9-]+$/)
      expect(token).not.toMatch(/\s/)
    }
  })

  it('points busy and hidden-from-sharing at the kept effects', () => {
    expect(effects).toContain(`.${visualStateClass.busy}::before`)
    expect(effects).toContain(`.${visualStateClass.hiddenFromSharing}`)
    expect(tokens).toContain(`.${visualStateClass.listening}`)
  })

  it('points empty, loading and error at the component layer', () => {
    expect(polish).toContain(`.${visualStateClass.empty} {`)
    expect(polish).toContain(`.${visualStateClass.loading} {`)
    expect(polish).toContain(`.${visualStateClass.error} {`)
  })
})
