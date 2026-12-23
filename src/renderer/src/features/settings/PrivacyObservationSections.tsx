import { Eye, FileText } from 'lucide-react'
import { Section } from '../../ui/Section'
import { AmbientObservationSection } from './AmbientObservationSection'
import { UsageCharterSection } from './UsageCharterSection'

/** The charter text in this build is an internal draft. Set to true only once an approved text replaces it. */
const USAGE_CHARTER_APPROVED: boolean = false

/** Settings › Privacy: what Métis notices in the background (G47) and, once approved, the usage charter. */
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
      {USAGE_CHARTER_APPROVED && (
        <Section
          title="Data handling"
          desc="Charte d'usage et cadre de conformité (Amaris / Mantu)."
          notice="privacy"
          icon={FileText}
        >
          <UsageCharterSection />
        </Section>
      )}
    </>
  )
}
