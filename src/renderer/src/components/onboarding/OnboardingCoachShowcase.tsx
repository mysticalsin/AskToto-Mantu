import { useEffect, useState } from 'react'
import { MetisMark } from '../MetisMark'
import {
  ONBOARDING_COACH_CAPTION,
  ONBOARDING_COACH_CUE,
  ONBOARDING_COACH_CUE_LATE,
  ONBOARDING_COACH_HEADING,
  ONBOARDING_COACH_LEAD,
  coachShowcaseAfterSlide,
  coachShowcaseInitialPhase,
  prefersReducedCoachMotion,
  type CoachShowcasePhase
} from '../../lib/onboarding-coach-showcase'

/**
 * Visible coaching experience for the coach step. The drawer slides in from the right
 * on its own. There is no radio, no button, and no placement write.
 */
export function OnboardingCoachShowcase(): JSX.Element {
  const [phase, setPhase] = useState<CoachShowcasePhase>(() => coachShowcaseInitialPhase(prefersReducedCoachMotion()))

  useEffect(() => {
    if (prefersReducedCoachMotion()) setPhase('settled')
  }, [])

  return (
    <aside
      className="onboard-coach-showcase"
      data-coach-showcase="right"
      data-coaching-section="showcase"
      aria-labelledby="onboarding-coach-title"
    >
      <div
        className="onboard-coach-showcase__stage"
        data-placement-preview="right-edge"
        data-appearance-preview="coach"
        data-appearance-phase={phase}
        data-onboard-appearance-step="coach"
      >
        <span className="onboard-coach-showcase__transcript" data-top-bar-preview="transcript" aria-hidden="true">
          Transcript
        </span>
        <div
          data-coach-drawer="true"
          data-edge-drawer="true"
          className={
            'onboard-coach-showcase__drawer' +
            (phase === 'in' ? ' onboard-coach-showcase__drawer--in' : ' onboard-coach-showcase__drawer--settled')
          }
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget) return
            setPhase((current) => coachShowcaseAfterSlide(current))
          }}
        >
          <span className="onboard-coach-showcase__disc" data-mid-disc="right" aria-hidden="true" />
          <MetisMark size={16} />
          <p className="onboard-coach-showcase__name">Coach</p>
          <p className="onboard-coach-showcase__cue" data-coach-cue="next">
            {ONBOARDING_COACH_CUE}
          </p>
          <p className="onboard-coach-showcase__cue onboard-coach-showcase__cue--late" data-coach-cue="bar">
            {ONBOARDING_COACH_CUE_LATE}
          </p>
        </div>
      </div>
      <h2 id="onboarding-coach-title" className="onboard-coach-showcase__title">
        {ONBOARDING_COACH_HEADING}
      </h2>
      <p className="onboard-coach-showcase__lead">{ONBOARDING_COACH_LEAD}</p>
      <p className="onboard-coach-showcase__caption" data-coach-caption="right">
        {ONBOARDING_COACH_CAPTION}
      </p>
    </aside>
  )
}
