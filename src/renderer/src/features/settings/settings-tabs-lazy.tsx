import { preloadableLazy } from '../../lib/preloadable-lazy'
import type { ActiveTabId } from './settings-tabs'

const operatorLicenseCard = preloadableLazy(() =>
  import('./OperatorLicenseCard').then((m) => ({ default: m.OperatorLicenseCard }))
)
const operatorSourceLine = preloadableLazy(() =>
  import('./OperatorReportingSection').then((m) => ({ default: m.OperatorSourceLine }))
)
const microsoftAccountSection = preloadableLazy(() =>
  import('./MicrosoftAccountSection').then((m) => ({ default: m.MicrosoftAccountSection }))
)
const profileEditor = preloadableLazy(() => import('./ProfileEditor').then((m) => ({ default: m.ProfileEditor })))

const personalizeModes = preloadableLazy(() =>
  import('./PersonalizeModes').then((m) => ({ default: m.PersonalizeModes }))
)
const coachTab = preloadableLazy(() => import('./CoachTab').then((m) => ({ default: m.CoachTab })))

const aiSection = preloadableLazy(() => import('./AiSection').then((m) => ({ default: m.AiSection })))
const intelligenceTab = preloadableLazy(() => import('./IntelligenceTab').then((m) => ({ default: m.IntelligenceTab })))
const audioTab = preloadableLazy(() => import('./AudioTab').then((m) => ({ default: m.AudioTab })))
const meetingsTab = preloadableLazy(() => import('./MeetingsTab').then((m) => ({ default: m.MeetingsTab })))

const commandsSection = preloadableLazy(() => import('./CommandsSection').then((m) => ({ default: m.CommandsSection })))
const shortcuts = preloadableLazy(() => import('./Shortcuts').then((m) => ({ default: m.Shortcuts })))

const privacyObservationSections = preloadableLazy(() =>
  import('./PrivacyObservationSections').then((m) => ({ default: m.PrivacyObservationSections }))
)
const meetingAudioSection = preloadableLazy(() =>
  import('./MeetingAudioSection').then((m) => ({ default: m.MeetingAudioSection }))
)
const sensitiveDataSection = preloadableLazy(() =>
  import('./SensitiveDataSection').then((m) => ({ default: m.SensitiveDataSection }))
)
const userMemorySection = preloadableLazy(() =>
  import('./UserMemorySection').then((m) => ({ default: m.UserMemorySection }))
)
const permissionsSection = preloadableLazy(() =>
  import('./PermissionsSection').then((m) => ({ default: m.PermissionsSection }))
)
const supportBundleSection = preloadableLazy(() =>
  import('./SupportBundleSection').then((m) => ({ default: m.SupportBundleSection }))
)
const operatorReportingSection = preloadableLazy(() =>
  import('./OperatorReportingSection').then((m) => ({ default: m.OperatorReportingSection }))
)

const aboutTab = preloadableLazy(() => import('./AboutTab').then((m) => ({ default: m.AboutTab })))
const settingsReportModal = preloadableLazy(() =>
  import('./SettingsReportModal').then((m) => ({ default: m.SettingsReportModal }))
)

export const OperatorLicenseCard = operatorLicenseCard.Component
export const OperatorSourceLine = operatorSourceLine.Component
export const MicrosoftAccountSection = microsoftAccountSection.Component
export const ProfileEditor = profileEditor.Component
export const PersonalizeModes = personalizeModes.Component
export const CoachTab = coachTab.Component
export const AiSection = aiSection.Component
export const IntelligenceTab = intelligenceTab.Component
export const AudioTab = audioTab.Component
export const MeetingsTab = meetingsTab.Component
export const CommandsSection = commandsSection.Component
export const Shortcuts = shortcuts.Component
export const PrivacyObservationSections = privacyObservationSections.Component
export const MeetingAudioSection = meetingAudioSection.Component
export const SensitiveDataSection = sensitiveDataSection.Component
export const UserMemorySection = userMemorySection.Component
export const PermissionsSection = permissionsSection.Component
export const SupportBundleSection = supportBundleSection.Component
export const OperatorReportingSection = operatorReportingSection.Component
export const AboutTab = aboutTab.Component
export const SettingsReportModal = settingsReportModal.Component

/** Preload the lazy chunk(s) for a Settings tab on pointer hover or keyboard focus. */
export function preloadSettingsTab(tab: ActiveTabId): void {
  switch (tab) {
    case 'language':
      return
    case 'personalize':
      void audioTab.preload()
      return
    case 'profile':
      void operatorLicenseCard.preload()
      void operatorSourceLine.preload()
      void microsoftAccountSection.preload()
      void profileEditor.preload()
      return
    case 'modes':
      void personalizeModes.preload()
      void coachTab.preload()
      return
    case 'ai':
      void aiSection.preload()
      return
    case 'connections':
    case 'intelligence':
      void intelligenceTab.preload()
      return
    case 'audio':
      void audioTab.preload()
      return
    case 'meetings':
      void audioTab.preload()
      void meetingsTab.preload()
      return
    case 'shortcuts':
      void commandsSection.preload()
      void shortcuts.preload()
      return
    case 'privacy':
      void privacyObservationSections.preload()
      void meetingAudioSection.preload()
      void sensitiveDataSection.preload()
      void userMemorySection.preload()
      void permissionsSection.preload()
      void supportBundleSection.preload()
      void operatorReportingSection.preload()
      return
    case 'about':
      void aboutTab.preload()
      return
  }
}

export function preloadSettingsReportModal(): void {
  void settingsReportModal.preload()
}
