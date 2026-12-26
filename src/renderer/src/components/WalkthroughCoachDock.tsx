/** Right-edge coach shell. Onboarding's frozen contract mounts this after sign-in. It starts no walkthrough. */
export function WalkthroughCoachHost(): null {
  return null
}

export function WalkthroughCoachDock(): JSX.Element {
  return (
    <div className="coach-dock" data-coach-dock="right">
      <WalkthroughCoachHost />
    </div>
  )
}
