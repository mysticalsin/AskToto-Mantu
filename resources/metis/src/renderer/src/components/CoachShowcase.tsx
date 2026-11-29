import { useState } from 'react'
import { COACH_SHOWCASE_NOTE, coachShowcaseAt, coachShowcaseStep } from '../lib/coach-showcase'

/** Example clips. The right edge shows this while Listen is off. Not a setting and not a live cue. */
export function CoachShowcase({ surface }: { surface: 'right-edge' | 'onboarding' }): JSX.Element {
  const [index, setIndex] = useState(0)
  const frame = coachShowcaseAt(index)
  return (
    <section className="coach-card" data-coach-showcase={surface} aria-label="Coach">
      <p className="coach-card__heading">{frame.heading}</p>
      <p className="coach-card__status">{COACH_SHOWCASE_NOTE}</p>
      <p className="coach-card__instruction" data-coach-say>
        {frame.clip.say}
      </p>
      <p className="coach-card__status">{frame.clip.chip}</p>
      <div className="coach-card__controls">
        <button
          type="button"
          className="coach-card__control no-drag focus-ring"
          aria-label="Previous clip"
          disabled={!frame.hasPrevious}
          onClick={() => setIndex((current) => coachShowcaseStep(current, -1))}
        >
          Previous
        </button>
        <button
          type="button"
          className="coach-card__control coach-card__control--primary no-drag focus-ring"
          aria-label="Next clip"
          disabled={!frame.hasNext}
          onClick={() => setIndex((current) => coachShowcaseStep(current, 1))}
        >
          Next
        </button>
      </div>
    </section>
  )
}
