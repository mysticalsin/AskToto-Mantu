import { Eye, FileText } from 'lucide-react'
import { Section } from '../../ui/Section'
import { AmbientObservationSection } from './AmbientObservationSection'
import { UsageCharterSection } from './UsageCharterSection'

/**
 * Settings › Privacy: what Métis notices in the background (G47) and the official Amaris / Mantu
 * Data handling usage charter & compliance framework.
 */
export function PrivacyObservationSections(): JSX.Element {
  return (
    <>
      <Section
        title="Background observation"
        desc="What Métis notices in the background, and what it keeps."
        notice="privacy"
        icon={Eye}
      >
        <AmbientObservationSection />
      </Section>
      <Section
        title="Data handling"
        desc="Charte d'usage et cadre de conformité (Amaris / Mantu)."
        notice="privacy"
        icon={FileText}
      >
        <UsageCharterSection />
      </Section>
    </>
  )
}
