import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

function readAppSurface(): string {
  const parts = [
    './App',
    './features/answer/useAskController',
    './features/answer/useQuickActions',
    './features/bar/AppGates',
    './features/bar/useOverlayChrome',
    './features/bar/useGlobalHotkeys',
    './features/bar/BarContainer'
  ]
  return parts
    .map((name) => readModuleSource(__dirname, name).text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const app = readAppSurface()
const NOTICE = 'Sign in to use your company AI, or connect your AI CLI in Settings.'

/**
 * QA blocker 5: in the company build nobody adds a personal API key. With no provider the user is pointed to
 * sign-in, the company AI, or their CLI. Copy only: the readiness gate and the org-policy and endpoint branches
 * are untouched.
 */
describe('QA blocker 5: the no-provider copy never tells the user to add an API key', () => {
  it('uses the sign-in / company AI / CLI sentence at both the quick-action gate and the under-bar notice', () => {
    expect(app).not.toContain('Add an API key or connect a provider')
    expect(app.split(NOTICE).length - 1).toBe(2)
  })

  it('does not label the under-bar prompt "Add your ... API key"', () => {
    expect(app).not.toMatch(/Add your \$\{[^}]+\} API key/)
    expect(app).toContain('Set up ${activeDef.label} in Settings')
  })

  it('keeps the org-restriction and endpoint remedies and the no-provider gate', () => {
    expect(app).toContain('Your organization restricts which providers you can use.')
    expect(app).toContain('No endpoint URL set for')
    expect(app).toMatch(/if \(settings\?\.providerReady \|\| localTaskReady \|\| settings\?\.localFallbackReady\) return true/)
  })

  it('has no em dash in the new copy', () => {
    expect(NOTICE).not.toMatch(/[—–]/)
  })
})
