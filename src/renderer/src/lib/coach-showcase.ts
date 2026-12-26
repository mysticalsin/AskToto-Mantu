/**
 * Example coach clips for the right-edge dock. The browser markup is checked against these functions.
 * Example lines only. Not a live-call measurement, and not a preference the user turns on.
 */
export interface CoachClip {
  id: string
  chip: string
  say: string
}

export const COACH_SHOWCASE_CLIPS: readonly CoachClip[] = [
  {
    id: 'pace',
    chip: 'Hand over',
    say: 'What does that look like on your side?'
  },
  {
    id: 'clarity',
    chip: 'Keep it short',
    say: 'Let me put that more simply.'
  },
  {
    id: 'commitment',
    chip: 'Pin a date',
    say: 'When do you need that from me?'
  },
  {
    id: 'discovery',
    chip: 'Go deeper',
    say: 'What is the hardest part of this today?'
  },
  {
    id: 'close',
    chip: 'Wrap up',
    say: 'Before we wrap up, who does what, and by when?'
  }
]

export const COACH_SHOWCASE_NOTE = 'Example clip. Not from a live call.'

export interface CoachShowcaseFrame {
  index: number
  count: number
  clip: CoachClip
  heading: string
  hasPrevious: boolean
  hasNext: boolean
}

function clampIndex(index: number): number {
  const last = COACH_SHOWCASE_CLIPS.length - 1
  if (!Number.isFinite(index) || index <= 0) return 0
  if (index >= last) return last
  return Math.trunc(index)
}

/** The clip at `index`, clamped to the ends. */
export function coachShowcaseAt(index: number): CoachShowcaseFrame {
  const count = COACH_SHOWCASE_CLIPS.length
  const i = clampIndex(index)
  return {
    index: i,
    count,
    clip: COACH_SHOWCASE_CLIPS[i],
    heading: `Clip ${i + 1} of ${count}`,
    hasPrevious: i > 0,
    hasNext: i < count - 1
  }
}

/** Move one clip. Stays put at either end. */
export function coachShowcaseStep(index: number, direction: -1 | 1): number {
  const frame = coachShowcaseAt(index)
  if (direction < 0) return frame.hasPrevious ? frame.index - 1 : frame.index
  return frame.hasNext ? frame.index + 1 : frame.index
}
