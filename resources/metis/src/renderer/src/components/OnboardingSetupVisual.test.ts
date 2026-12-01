import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

/** The setup row's status must be the wrapping line, not the one-line ellipsis Tony saw. */
describe('onboarding setup status source', () => {
  it('renders status through SetupStatusLine and does not ellipsize it', () => {
    const src = readModuleSource(__dirname, './OnboardingExperience').text
    expect(src).toContain('SetupStatusLine')
    expect(src).not.toContain('min-w-0 truncate text-[11px]')
  })

  it('stacks only the onboarding meeting-audio row', () => {
    const setup = readModuleSource(__dirname, './OnboardingCaptureRight').text
    const row = readModuleSource(__dirname, './CaptureRightRow').text
    expect(setup).toContain('stacked')
    expect(row).toContain('data-capture-layout="stack"')
    expect(row).toContain('HINT_SLOT')
    expect(row).toContain('ACTION_SLOT')
  })
})
