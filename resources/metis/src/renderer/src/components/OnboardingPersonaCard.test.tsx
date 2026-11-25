import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ONBOARDING_PERSONAS } from '../lib/persona-vibe'
import { OnboardingPersonaCard } from './OnboardingPersonaCard'

const render = (selected: boolean) =>
  renderToStaticMarkup(<OnboardingPersonaCard persona={ONBOARDING_PERSONAS[0]} selected={selected} onPick={() => {}} />)

describe('persona card', () => {
  it('shows a visible check only on the chosen card', () => {
    expect(render(true)).toContain('data-persona-check')
    expect(render(false)).not.toContain('data-persona-check')
  })
  it('keeps the same class and content otherwise', () => {
    const on = render(true).replace(/ is-selected/, '').replace(/<span[^>]*persona-select-ring[^>]*><\/span>/, '')
    const strip = (h: string) => h.replace(/<svg[^>]*data-persona-check[\s\S]*?<\/svg>/, '').replace(/aria-pressed="(true|false)"/, '')
    expect(strip(on)).toBe(strip(render(false)))
  })
})
