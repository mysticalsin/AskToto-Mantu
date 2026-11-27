import { Eye } from 'lucide-react'
import { Section } from '../../ui/Section'
import { AmbientObservationSection } from './AmbientObservationSection'

/**
 * Settings › Privacy: what Métis notices in the background (G47). The always-open data table and the task
 * browser are not mounted here. Their modules stay in the tree. A missing foreground watcher is said once,
 * on that row, not again in this heading.
 */
export function PrivacyObservationSections(): JSX.Element {
  return (
    <Section
      title="Background observation"
      desc="What Métis notices in the background, and what it keeps."
      notice="privacy"
      icon={Eye}
    >
      <AmbientObservationSection />
    </Section>
  )
}
