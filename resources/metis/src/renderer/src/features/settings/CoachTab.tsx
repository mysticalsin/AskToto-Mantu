import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { useOrgCoachingOff } from '../../lib/live-coach/use-org-coaching'
import { useCompanyIntelSources } from '../../lib/live-coach/use-company-intel-sources'
import { ConnectionsLinkRow } from './connections/ConnectionsTab'
import { CompanyIntelSection } from './CompanyIntelSection'
import { LiveCoachSection } from './LiveCoachSection'

/** Settings → Coach: every coach control in one place. The coach is off until the owner turns it on here. */
export function CoachTab({
  settings,
  patch,
  onOpenConnections
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onOpenConnections?: () => void
}): JSX.Element {
  const orgCoachingOff = useOrgCoachingOff()
  const intelSources = useCompanyIntelSources()
  const [asking, setAsking] = useState(false)
  // The question is only for an unlocked coach that is still off. Anything else drops it.
  useEffect(() => {
    const locked = orgCoachingOff || settings.liveCoach || settings.managedKeys.includes('liveCoach')
    if (locked) setAsking(false)
  }, [orgCoachingOff, settings.liveCoach, settings.managedKeys])
  // Turning the coach on asks first. Accept saves the switch on; Refuse drops it back to off and saves nothing.
  const answer = (accepted: boolean): void => {
    setAsking(false)
    if (accepted) void patch({ liveCoach: true })
  }
  return (
    <>
      <LiveCoachSection
        settings={settings}
        patch={(p) => {
          if (p.liveCoach === false) setAsking(false)
          void patch(p)
        }}
        orgCoachingOff={orgCoachingOff}
        asking={asking}
        onAsk={() => setAsking(true)}
        onAnswer={answer}
      />
      <ConnectionsLinkRow onOpen={onOpenConnections} />
      {/* Company intel: its own switch per source, every one off, and none read while the coach is off. */}
      <CompanyIntelSection sources={intelSources} settings={settings} patch={patch} />
    </>
  )
}
