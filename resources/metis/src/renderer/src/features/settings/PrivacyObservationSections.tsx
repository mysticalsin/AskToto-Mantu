import { Eye } from 'lucide-react'
import { Section } from '../../ui/Section'
import { AmbientObservationSection } from './AmbientObservationSection'
import { DataDisclosureSection } from './DataDisclosureSection'
import { SHOW_BEYOND_MVP } from './mvp-scope'
import { TaskBrowserSection } from './TaskBrowserSection'

/**
 * Settings › Privacy: the per-data-type table (G83), what Métis notices in the background (G47) and the task
 * browser's separate profile (G41, outside the MVP scope: hidden while SHOW_BEYOND_MVP is off). The table mounts here
 * so SettingsRoot stays unchanged.
 */
export function PrivacyObservationSections(): JSX.Element {
  return (
    <>
      <DataDisclosureSection />
      <Section
        title="Background observation"
        desc="What Métis notices in the background, and what it keeps."
        icon={Eye}
      >
        <AmbientObservationSection />
      </Section>
      {SHOW_BEYOND_MVP && <TaskBrowserSection />}
    </>
  )
}
