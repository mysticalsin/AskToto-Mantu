/**
 * Sweep A onboarding red test, cherry-picked unchanged from sweep-a 68824845.
 * Do not skip, xfail, or weaken this assertion.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('sweep A UX and WCAG 2.2 AA contracts', () => {
  it('traps Tab inside the skip-setup dialog', () => {
    const skip = src('src/renderer/src/components/OnboardingSkip.tsx')
    expect(skip).toMatch(/key === 'Tab'/)
  })

})
