/**
 * The public settings object exposes profileName. The stored name is profile.name.
 * A blank name stays null.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PublicSettingsSchema } from './ipc'

const ROOT = join(__dirname, '../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('profile name is profile.name', () => {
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

  it('reads a display name from profile.name and leaves a blank name null', async () => {
    const mod = await import('./sso-onboarding')
    expect(typeof mod.profileNameFromSettings).toBe('function')
    expect('skippedAuthSettingsPatch' in mod).toBe(false)
    const profileNameFromSettings = mod.profileNameFromSettings as (settings: {
      profile?: ({ name?: string | null } & Record<string, unknown>) | null
    }) => string | null

    expect(
      profileNameFromSettings({
        profile: { name: 'QA Person', role: '', company: '', resume: '', jobDescription: '', notes: '' }
      })
    ).toBe('QA Person')
    expect(profileNameFromSettings({ profile: { name: 'QA Person' } })).toBe('QA Person')
    expect(profileNameFromSettings({ profile: { name: '' } })).toBeNull()
    expect(profileNameFromSettings({ profile: { name: '   ' } })).toBeNull()
    expect(profileNameFromSettings({ profile: null })).toBeNull()
    expect(profileNameFromSettings({})).toBeNull()
  })
})
