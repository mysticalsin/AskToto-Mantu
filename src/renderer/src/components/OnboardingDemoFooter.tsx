import { demoFooterActions, type DemoFooterActionId } from '../lib/onboarding-demo-footer'

/**
 * The shared scenario strip. Callers pass the current part; the button set does not change with it.
 */
export function OnboardingDemoFooter({
  part,
  canLeaveShowcase = false,
  previewId,
  describedBy,
  onPrevious,
  onReplay,
  onNext
}: {
  part: number
  /** True when a scene sits behind part 1, so Previous can leave the demo. */
  canLeaveShowcase?: boolean
  previewId: string
  /** The live status line. Next points at it. */
  describedBy?: string
  onPrevious: () => void
  onReplay: () => void
  onNext: () => void
}): JSX.Element {
  const run: Record<DemoFooterActionId, () => void> = {
    previous: onPrevious,
    replay: onReplay,
    next: onNext
  }
  return (
    <div
      role="group"
      aria-label="Demo playback"
      data-onboard-footer="scenario"
      className="onboard-demo-footer flex w-full max-w-[880px] flex-wrap items-center justify-center gap-2"
    >
      {demoFooterActions(part, canLeaveShowcase).map((action) => (
        <button
          key={action.id}
          type="button"
          className="onboard-cta no-drag focus-ring"
          disabled={action.disabled}
          aria-controls={previewId}
          aria-describedby={action.id === 'next' ? describedBy : undefined}
          data-demo-footer-action={action.id}
          onClick={run[action.id]}
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
