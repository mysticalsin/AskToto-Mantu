import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DICTATION_SETTINGS, type DictationSettings } from '@shared/dictation-options'
import { INDICATOR_STYLE_CARDS, IndicatorGallery } from './IndicatorGallery'
import { SmartDictationPanel } from './SmartDictationPanel'

function renderGallery(
  overrides: Partial<DictationSettings> = {},
  props: { disabled?: boolean; windows?: boolean } = {}
): string {
  const dictation: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS, ...overrides }
  return renderToStaticMarkup(
    createElement(IndicatorGallery, {
      dictation,
      disabled: props.disabled ?? false,
      managed: false,
      windows: props.windows ?? false,
      displays: [
        { id: '1', label: 'Built-in Retina' },
        { id: '2', label: 'Studio Display' }
      ],
      onChange: () => undefined
    })
  )
}

describe('IndicatorGallery (V7)', () => {
  it('renders all 10 presence cards with Top Notch, Test pulse, new toggles, and zero em dashes or codenames', () => {
    const html = renderGallery()
    expect(INDICATOR_STYLE_CARDS).toHaveLength(10)
    expect(INDICATOR_STYLE_CARDS.some((c) => c.id === 'notch' && c.title === 'Top Notch')).toBe(true)
    for (const card of INDICATOR_STYLE_CARDS) {
      expect(html).toContain(`data-indicator-card="${card.id}"`)
      expect(html).toContain(`data-indicator-preview="${card.id}"`)
      expect(html).toContain(card.title)
    }
    expect(html).toContain('Test pulse')
    expect(html).toContain('data-indicator-test-pulse')
    expect(html).toContain('Pill layout')
    expect(html).toContain('Follow active window')
    expect(html).toContain('Studio Display')
    expect(html).toContain('Live preview in pill')
    expect(html).toContain('Meeting edge dock')
    expect(html).toContain('Meeting notch ears')
    expect(html).toContain('Menu bar activity icon')
    expect(html).not.toMatch(/\u2014/)
    expect(html).not.toMatch(/Obsidian|Jarvis|Vibe Island/)
  })

  it('shows Glass Orb tint/size/opacity controls only when glass is selected and edge side only when edge is selected', () => {
    const glassHtml = renderGallery({ hudStyle: 'glass', hudGlassTint: 'mint', hudGlassIdleOpacity: 0.7 })
    expect(glassHtml).toContain('data-glass-orb-controls')
    expect(glassHtml).toContain('Idle opacity')
    expect(glassHtml).toContain('70%')
    expect(glassHtml).not.toContain('Pill layout')

    const edgeHtml = renderGallery({ hudStyle: 'edge', hudEdgeSide: 'left' })
    expect(edgeHtml).toContain('Edge side')
    expect(edgeHtml).toContain('Left')
    expect(edgeHtml).not.toContain('Right')
  })

  it('freezes live mini-previews under prefers-reduced-motion and hides macOS menu bar toggle on Windows', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }))
    try {
      const reducedHtml = renderGallery({ hudStyle: 'pill' }, { windows: true })
      expect(reducedHtml).not.toContain('data-indicator-animated="true"')
      expect(reducedHtml).not.toContain('Menu bar activity icon')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('SmartDictationPanel renders all smart dictation controls with zero em dashes or codenames', () => {
    const html = renderToStaticMarkup(
      createElement(SmartDictationPanel, {
        dictation: {
          ...DEFAULT_DICTATION_SETTINGS,
          smartLinks: [{ trigger: 'my calendar', label: 'Calendar', url: 'https://cal.example.com' }],
          voiceSnippets: [{ trigger: 'intro', expansion: 'Thanks for reaching out.' }],
          customSpokenRules: [{ id: 'r1', spoken: 'q four', written: 'Q4', enabled: true }]
        },
        disabled: false,
        managed: false,
        onChange: () => undefined
      })
    )
    expect(html).toContain('Smart dictation')
    expect(html).toContain('Pause media while dictating')
    expect(html).toContain('Audio quality alerts')
    expect(html).toContain('Smart spacing and casing')
    expect(html).toContain('Smart auto-lists')
    expect(html).toContain('Fast streaming pre-decode')
    expect(html).toContain('Continuous hands-free (HotMic)')
    expect(html).toContain('Fact-guarded AI polish')
    expect(html).toContain('Custom spoken rules')
    expect(html).toContain('q four -&gt; Q4')
    expect(html).toContain('Formatting style')
    expect(html).toContain('Email sign-off')
    expect(html).toContain('Transform highlighted text')
    expect(html).toContain('Recover interrupted clips')
    expect(html).toContain('Voice insights')
    expect(html).toContain('Smart links')
    expect(html).toContain('Voice snippets')
    expect(html).toContain('my calendar (Calendar)')
    expect(html).toContain('intro: Thanks for reaching out.')
    expect(html).not.toMatch(/\u2014/)
    expect(html).not.toMatch(/Obsidian|Jarvis|Vibe Island/)
  })
})
