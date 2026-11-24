/**
 * Exclusive onboarding after Skip must be able to finish.
 * Skip records microsoftAuth=skipped without a Microsoft session, and the early
 * exclusive window can ask for the package profile before that IPC exists.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

const finishPatch = {
  mode: 'meeting',
  recordingConsent: true,
  onboardingDone: true,
  onboardingDoneAt: 1_700_000_000_000
}

describe('Skip seat can persist onboarding completion', () => {
  it('admits only the Ready finish keys after microsoftAuth is already skipped', async () => {
    const mod = await import('./sso-onboarding')
    const admit = mod.skippedSeatOnboardingCompletionPatch as
      | ((microsoftAuth: string | undefined, patch: unknown) => { ok: boolean; patch?: Record<string, unknown> })
      | undefined
    expect(typeof admit, 'settingsSet must share one completion allow-list').toBe('function')
    if (!admit) return

    expect(admit('skipped', finishPatch)).toEqual({ ok: true, patch: finishPatch })
    expect(admit('skipped', { onboardingDone: true })).toEqual({
      ok: true,
      patch: { onboardingDone: true }
    })
    expect(admit('signedOut', finishPatch)).toEqual({ ok: false })
    expect(admit('signedIn', finishPatch)).toEqual({ ok: false })
    expect(admit(undefined, finishPatch)).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, onboardingDone: false })).toEqual({ ok: false })
    expect(admit('skipped', { onboardingDoneAt: finishPatch.onboardingDoneAt })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, licenseValid: true })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, microsoftAuth: 'signedIn' })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, profile: { name: 'Tony' } })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, provider: 'openai' })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, azureTenantId: 'tenant' })).toEqual({ ok: false })
    expect(admit('skipped', null)).toEqual({ ok: false })
    expect(admit('skipped', [])).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, mode: '' })).toEqual({ ok: false })
    expect(admit('skipped', { ...finishPatch, onboardingDoneAt: Number.NaN })).toEqual({ ok: false })
  })

  it('settingsSet applies that allow-list before the unauthenticated refusal', () => {
    const index = src('src/main/index.ts')
    const carve = index.slice(index.indexOf('if (!requireAuth()) {'), index.indexOf('const p = patch ?? {}'))
    const admitAt = carve.indexOf('skippedSeatOnboardingCompletionPatch(getSettings().microsoftAuth, patch)')
    const bootstrapAt = carve.indexOf('if (!ssoBootstrapAllowed()) return publicSettings()')
    expect(admitAt, 'a skipped seat must be able to finish onboarding while still signed out').toBeGreaterThan(-1)
    expect(bootstrapAt).toBeGreaterThan(-1)
    expect(admitAt).toBeLessThan(bootstrapAt)
    expect(carve).toMatch(/if \(completion\.ok\) \{\s*setSettings\(completion\.patch\)/)
    expect(carve).toMatch(/reason: 'skipped_onboarding_completion'/)
    expect(carve).not.toMatch(/microsoftAuth:\s*'signedIn'/)
  })

  it('keeps Skip for now on the sign-in wall', () => {
    expect(src('src/renderer/src/components/SignInWall.tsx')).toMatch(/Skip for now/)
    expect(src('src/main/ipc/sso-onboarding-ipc.ts')).toMatch(/skippedAuthSettingsPatch\(/)
  })
})

describe('lean package inventory file cap', () => {
  it('covers the observed lean inventory of 4835 core files', () => {
    const contract = src('src/main/features/components/speech-pack/package-contract.ts')
    const match = contract.match(/const MAX_INVENTORY_FILES = (\d+)/)
    expect(match, 'isInventory must name its coreFiles cap').not.toBeNull()
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(4835)
    expect(contract).toMatch(/record\.coreFiles\.length > MAX_INVENTORY_FILES/)
  })
})
