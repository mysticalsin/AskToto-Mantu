import { coachNextFrom, sourceChipLabel } from './coach-next'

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
    <section aria-label="Live coach cues" className="coach-edge-contents" data-live-coach-mount>
      {next.cards.map((item) => (
        <article
          key={`${item.role}-${item.text}`}
          className="coach-tip"
          data-coach-card={item.role}
          data-coach-source={item.source}
        >
          <p className="coach-card-label">{item.role === 'ask' ? 'Ask' : 'Know'}</p>
          <p>{item.text}</p>
          <p className="coach-source">{sourceChipLabel(item.source)}</p>
        </article>
      ))}
    </section>
  )
}
