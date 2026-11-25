import type { PublicSettings } from '@shared/ipc'
import { useOrgCoachingOff } from '../../lib/live-coach/use-org-coaching'
import { LiveCoachSection } from './LiveCoachSection'

/** Settings → Coach: every coach control in one place. The coach is off until the owner turns it on here. */
export function CoachTab({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
}): JSX.Element {
  const orgCoachingOff = useOrgCoachingOff()
  return <LiveCoachSection settings={settings} patch={(p) => void patch(p)} orgCoachingOff={orgCoachingOff} />
}
