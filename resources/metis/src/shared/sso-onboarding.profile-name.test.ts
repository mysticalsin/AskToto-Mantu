/**
 * BUG-W8-003: Skip for now with a filled name must leave that name on the
 * settings object toto.getSettings() returns. Wave-8 reads `profileName`.
 * The persisted field is profile.name; an empty name stays null.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PublicSettingsSchema } from './ipc'

const ROOT = join(__dirname, '../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

const blankProfile = {
  name: '',
  role: 'QA',
  company: 'Mantu',
  resume: 'kept-resume',
  jobDescription: 'kept-jd',
  notes: 'kept-notes'
}

describe('Skip retains the display name as profileName', () => {
  it('exposes profileName on the public settings object getSettings returns', () => {
    expect(PublicSettingsSchema.shape.profileName, 'PublicSettings.profileName').toBeDefined()
    const index = src('src/main/index.ts')
    const pub = index.slice(
      index.indexOf('function publicSettings(): PublicSettings {'),
      index.indexOf('function onboardingExclusiveLive')
    )
    expect(pub, 'publicSettings must project profileName').toMatch(/profileName:\s*profileNameFromSettings\(s\)/)
    const get = index.slice(
      index.indexOf('ipcMain.handle(IPC.settingsGet'),
      index.indexOf('ipcMain.handle(IPC.dismissFailoverNotice')
    )
    expect(get, 'unsigned-in getSettings must still return profileName').toMatch(
      /profileName:\s*profileNameFromSettings\(\{\s*profile\s*\}\)/
    )
    expect(index, 'the ship path does not register a sign-in skip').not.toMatch(/registerSsoSkipIpc/)
    expect(src('src/renderer/src/components/SignInWall.tsx')).not.toMatch(/Skip for now/)
  })

  it('keeps Tony QA after Skip and leaves a blank name null', async () => {
    const mod = await import('./sso-onboarding')
    expect(typeof mod.profileNameFromSettings).toBe('function')
    expect(typeof mod.skippedAuthSettingsPatch).toBe('function')
    const profileNameFromSettings = mod.profileNameFromSettings as (settings: {
      profile?: ({ name?: string | null } & Record<string, unknown>) | null
    }) => string | null
    const skippedAuthSettingsPatch = mod.skippedAuthSettingsPatch as <T extends { name: string }>(
      profile: T,
      name: string
    ) =>
      | { ok: true; patch: { microsoftAuth: 'skipped'; profile: T } }
      | { ok: false; error: string }

    const built = skippedAuthSettingsPatch(blankProfile, '  Tony QA  ')
    expect(built).toEqual({
      ok: true,
      patch: {
        microsoftAuth: 'skipped',
        profile: { ...blankProfile, name: 'Tony QA' }
      }
    })
    if (!built.ok) return
    expect(built.patch).not.toHaveProperty('onboardingDone')
    expect(profileNameFromSettings(built.patch)).toBe('Tony QA')
    // The Wave-8 dump stored the name on profile and had no profileName key.
    expect(
      profileNameFromSettings({
        profile: { name: 'Tony QA', role: '', company: '', resume: '', jobDescription: '', notes: '' }
      })
    ).toBe('Tony QA')
    expect(profileNameFromSettings({ profile: { name: 'Tony QA' } })).toBe('Tony QA')
    expect(profileNameFromSettings({ profile: { name: '' } })).toBeNull()
    expect(profileNameFromSettings({ profile: { name: '   ' } })).toBeNull()
    expect(profileNameFromSettings({ profile: null })).toBeNull()
    expect(profileNameFromSettings({})).toBeNull()
    expect(skippedAuthSettingsPatch(blankProfile, '')).toEqual({ ok: false, error: 'Name is required.' })
    expect(skippedAuthSettingsPatch(blankProfile, '   ')).toEqual({ ok: false, error: 'Name is required.' })
    expect(profileNameFromSettings({ profile: { name: '   ' } })).toBeNull()
  })
})
