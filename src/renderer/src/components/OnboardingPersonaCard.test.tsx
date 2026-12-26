import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ONBOARDING_PERSONAS } from '../lib/persona-vibe'
import { OnboardingPersonaCard } from './OnboardingPersonaCard'

const CHANGES_SENTENCES = [
  'answers first, no padding',
  'Tracks decisions, owners, and the number that forces a call.',
  'Names the objection as it lands',
  'one STAR probe at a time',
  'Writes the spoken answer in the first sentence',
  'Never concede for free.',
  'then one proof point.',
  'empathy first, then what you will do',
  'ask for a booked meeting.'
]

const render = (selected: boolean) =>
  renderToStaticMarkup(<OnboardingPersonaCard persona={ONBOARDING_PERSONAS[0]} selected={selected} onPick={() => {}} />)

describe('persona card', () => {
  it('shows a visible check only on the chosen card', () => {
    expect(render(true)).toContain('data-persona-check')
    expect(render(false)).not.toContain('data-persona-check')
  })
  it('the check is as visible as the coach choice check: ink colour, at least 14px, bold stroke', () => {
    const svg = /<svg[^>]*data-persona-check[^>]*>/.exec(render(true))?.[0] ?? ''
    expect(svg).toContain('--color-ink')
    expect(svg).not.toContain('--color-accent')
    expect(Number(/width="(\d+)"/.exec(svg)?.[1])).toBeGreaterThanOrEqual(14)
    expect(Number(/stroke-width="([\d.]+)"/.exec(svg)?.[1])).toBeGreaterThanOrEqual(2.4)
  })
  it('keeps the short vibe and does not render a changes sentence', () => {
    for (const persona of ONBOARDING_PERSONAS) {
      for (const selected of [false, true]) {
        const html = renderToStaticMarkup(
          <OnboardingPersonaCard persona={persona} selected={selected} onPick={() => {}} />
        )
        const visible = html.replace(/&#x27;|&apos;/g, "'")
        expect(visible).toContain(persona.label)
        expect(visible).toContain(persona.vibe)
        expect(html).toContain('onboard-persona-vibe')
        expect(html).not.toContain('onboard-persona-changes')
        for (const sentence of CHANGES_SENTENCES) expect(html).not.toContain(sentence)
      }
    }
  })
  it('keeps the same class and content otherwise', () => {
    const on = render(true).replace(/ is-selected/, '').replace(/<span[^>]*persona-select-ring[^>]*><\/span>/, '')
    const strip = (h: string) =>
      h.replace(/<svg[^>]*data-persona-check[\s\S]*?<\/svg>/, '').replace(/aria-pressed="(true|false)"/, '')
    expect(strip(on)).toBe(strip(render(false)))
  })
})
