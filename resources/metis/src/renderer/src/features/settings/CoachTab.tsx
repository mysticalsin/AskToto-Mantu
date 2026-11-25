import type { PublicSettings } from '@shared/ipc'
import { useCoachSourcesList } from '../../lib/live-coach/use-coach-sources-list'
import { useOrgCoachingOff } from '../../lib/live-coach/use-org-coaching'
import { CoachSourcesSection } from './CoachSourcesSection'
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
  const sources = useCoachSourcesList()
  return (
    <>
      <LiveCoachSection settings={settings} patch={(p) => void patch(p)} orgCoachingOff={orgCoachingOff} />
      {/* Every switch here starts off, and the coach reads from none of them until it is on too. */}
      <CoachSourcesSection sources={sources} settings={settings} patch={(p) => void patch(p)} />
    </>
  )
}
