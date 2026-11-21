import { getSettings, setSettings } from './store'
import { auditLog } from './logger'
import { ALLOW_TEMP_SSO_SKIP } from './auth-enforcement'

/**
 * Leave the Microsoft wall without a browser round trip.
 * The name field starts empty and must be typed. Title is not filled, because there is no signed-in profile.
 */
export function applyTemporarySsoSkip(name: unknown): { ok: true } | { ok: false; error: string } {
  if (!ALLOW_TEMP_SSO_SKIP) return { ok: false, error: 'Sign in with your Mantu account.' }
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed) return { ok: false, error: 'Name is required.' }
  const current = getSettings()
  setSettings({
    microsoftAuth: 'skipped',
    profile: { ...current.profile, name: trimmed },
    onboardingDone: true,
    onboardingDoneAt: Date.now()
  })
  auditLog('auth.skip', { attribution: 'skipped-sso' })
  return { ok: true }
}
