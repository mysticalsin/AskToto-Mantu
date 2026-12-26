import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OnboardingWindowControls } from './OnboardingWindowControls'

describe('OnboardingWindowControls', () => {
  it('renders Minimize, Windowed toggle, and Quit buttons with Métis branding', () => {
    const html = renderToStaticMarkup(<OnboardingWindowControls />)
    expect(html).toContain('aria-label="Minimize"')
    expect(html).toContain('data-onboarding-windowed-toggle')
    expect(html).toContain('aria-label="Windowed mode"')
    expect(html).toContain('aria-label="Quit Métis"')
    expect(html).not.toMatch(/asktoto/i)
  })
})
