import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../styles/effects.css'), 'utf8')

describe('onboarding compositor stops after onboarding completes', () => {
  it('settled pages drop hero and grid animations even when the user is typing', () => {
    expect(css).toMatch(/html\.metis-onboarding-settled \.onboard-hero-poster/)
    expect(css).toMatch(/html\.metis-onboarding-settled \.onboard-hero-video video/)
    expect(css).toMatch(/html\.metis-onboarding-settled \.onboard-kinetic-grid/)
    const rule = css.slice(css.indexOf('html.metis-onboarding-settled'))
    expect(rule).toMatch(/animation:\s*none !important/)
  })
})
