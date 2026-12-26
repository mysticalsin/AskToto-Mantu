import type { ActiveTabId } from '../renderer/src/features/settings/settings-tabs'

export { OperatorLicenseCard } from '../renderer/src/features/settings/OperatorLicenseCard'
export {
  OperatorReportingSection,
  OperatorSourceLine
} from '../renderer/src/features/settings/OperatorReportingSection'
export { MicrosoftAccountSection } from '../renderer/src/features/settings/MicrosoftAccountSection'
export { ProfileEditor } from '../renderer/src/features/settings/ProfileEditor'
export { PersonalizeModes } from '../renderer/src/features/settings/PersonalizeModes'
export { CoachTab } from '../renderer/src/features/settings/CoachTab'
export { AiSection } from '../renderer/src/features/settings/AiSection'
export { IntelligenceTab } from '../renderer/src/features/settings/IntelligenceTab'
export { AudioTab } from '../renderer/src/features/settings/AudioTab'
export { MeetingsTab } from '../renderer/src/features/settings/MeetingsTab'
export { CommandsSection } from '../renderer/src/features/settings/CommandsSection'
export { Shortcuts } from '../renderer/src/features/settings/Shortcuts'
export { PrivacyObservationSections } from '../renderer/src/features/settings/PrivacyObservationSections'
export { MeetingAudioSection } from '../renderer/src/features/settings/MeetingAudioSection'
export { SensitiveDataSection } from '../renderer/src/features/settings/SensitiveDataSection'
export { UserMemorySection } from '../renderer/src/features/settings/UserMemorySection'
export { PermissionsSection } from '../renderer/src/features/settings/PermissionsSection'
export { SupportBundleSection } from '../renderer/src/features/settings/SupportBundleSection'
export { AboutTab } from '../renderer/src/features/settings/AboutTab'
export { SettingsReportModal } from '../renderer/src/features/settings/SettingsReportModal'

export function preloadSettingsTab(_tab: ActiveTabId): void {}

export function preloadSettingsReportModal(): void {}
