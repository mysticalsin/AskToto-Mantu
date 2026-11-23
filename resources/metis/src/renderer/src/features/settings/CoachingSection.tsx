import { Compass } from 'lucide-react'
import { WalkthroughCoachHost } from '../../components/WalkthroughCoachCard'
import { Section } from '../../ui/Section'

/** Mode & display name Tony looks for. The meeting coach itself is the right-edge dock. */
export function CoachingSection(): JSX.Element {
  return (
    <Section title="Coaching" icon={Compass}>
      <p className="m-0 px-1 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Coaching stays on the right edge. It is not a chat overlay position, and it stays hidden during onboarding.
      </p>
      <WalkthroughCoachHost />
    </Section>
  )
}
