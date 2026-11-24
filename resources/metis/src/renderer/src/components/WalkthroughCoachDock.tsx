import { WalkthroughCoachHost } from './WalkthroughCoachCard'

/** Right-edge coach. Mounted only after onboarding, never at the top of the chat sidecar. */
export function WalkthroughCoachDock(): JSX.Element {
  return (
    <div className="coach-dock" data-coach-dock="right">
      <WalkthroughCoachHost />
    </div>
  )
}
