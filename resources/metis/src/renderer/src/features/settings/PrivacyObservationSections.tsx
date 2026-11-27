import { Eye } from 'lucide-react'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { Section } from '../../ui/Section'
import { AmbientObservationSection } from './AmbientObservationSection'

/**
 * Settings › Privacy: what Métis notices in the background (G47). The always-open data table and the task
 * browser are not mounted here. Their modules stay in the tree.
 */
export function PrivacyObservationSections(): JSX.Element {
  const linux = settingsCopyPlatform() === 'linux'
  return (
    <Section
      title="Background observation"
      desc={
        linux
          ? 'This computer does not notice which app is in front.'
          : 'What Métis notices in the background, and what it keeps.'
      }
      notice="privacy"
      icon={Eye}
    >
      <AmbientObservationSection />
    </Section>
  )
}
