import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import type { SettingsObservation } from '../../settings-observation'

/**
 * Whether meeting audio may be spooled right now: the Settings switch (default on, managed policy already merged into
 * the published value) must not be off, the settings must be readable, and the meeting must not be a summary-only
 * profile (no transcript is kept at all, so no audio is either). Unreadable settings fail closed.
 */
export function meetingAudioAllowed(published: SettingsObservation | null): boolean {
  if (!published || !published.readable) return false
  const settings = published.settings
  if (settings.keepMeetingAudioForCarefulPass === false) return false
  return !isSummaryOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? settings))
}
