import {
  CHAT_OVERLAY_PLACEMENTS,
  parseOverlayPlacement,
  type OverlayPlacement
} from '@shared/overlay-placement'

const CHAT_PLACEMENT_COPY: Record<(typeof CHAT_OVERLAY_PLACEMENTS)[number], { title: string; desc: string }> = {
  'top-center': {
    title: 'Top center',
    desc: 'The familiar position above your work.'
  }
}

function PlacementDiagram({ id }: { id: OverlayPlacement }): JSX.Element {
  return (
    <div
      className={`overlay-placement-diagram overlay-placement-diagram--${id}`}
      data-placement-diagram={id}
      aria-hidden="true"
    >
      <span className="overlay-placement-diagram__desktop" />
      <span className="overlay-placement-diagram__mark" />
    </div>
  )
}

/** Physical location only. Visual chrome remains selected by OverlayChromePicker. */
export function OverlayPlacementPicker({
  value,
  locked,
  onChange
}: {
  value: unknown
  locked: boolean
  onChange: (id: OverlayPlacement) => void
}): JSX.Element {
  const selected = parseOverlayPlacement(value)
  return (
    <div role="radiogroup" aria-label="Overlay position" className="overlay-chrome-grid">
      {CHAT_OVERLAY_PLACEMENTS.map((id) => {
        const on = selected === 'top-center'
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={locked}
            onClick={() => onChange(id)}
            className={
              'overlay-chrome-card no-drag focus-ring ' +
              (on ? 'overlay-chrome-card--selected' : '') +
              (locked ? ' opacity-60' : '')
            }
          >
            <PlacementDiagram id={id} />
            <span className="overlay-chrome-card__title">
              {CHAT_PLACEMENT_COPY[id].title}
              {id === 'top-center' ? <span className="overlay-chrome-card__default">Default</span> : null}
            </span>
            <span className="overlay-chrome-card__desc">{CHAT_PLACEMENT_COPY[id].desc}</span>
          </button>
        )
      })}
    </div>
  )
}
