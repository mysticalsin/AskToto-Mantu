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
    <div className="coach-live-panel" data-coach-appearance="shown">
      <aside className="right-edge-sidecar__drawer" aria-label="Live coach cues">
        <section className="right-edge-sidecar__coach" data-live-coach-mount>
          <div className="coach-edge-contents">
            {next.cards.map((item) => (
              <article
                key={`${item.role}-${item.text}`}
                className="coach-tip"
                data-coach-card={item.role}
                data-coach-source={item.source}
              >
                <p className="coach-card-label">{item.role === 'ask' ? 'Ask' : 'Know'}</p>
                <p className="coach-card-body">{item.text}</p>
                <p className="coach-source">{sourceChipLabel(item.source)}</p>
              </article>
            ))}
          </div>
        </section>
      </aside>
    </div>
  )
}
