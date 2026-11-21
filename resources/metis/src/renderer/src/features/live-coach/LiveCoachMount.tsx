import { coachNextFrom } from './coach-next'

/** The cue card for the coach window. It does not replace the user's selected processor. */
export function LiveCoachMount(props: {
  mode?: string
  prior?: string
  current?: string
  spotlight?: string
  company?: string
}): JSX.Element | null {
  const next = coachNextFrom(props)
  if (!next) return null
  return (
    <section aria-label="Live coach cues" data-live-coach-mount>
      <p>{next.text}</p>
    </section>
  )
}
