import { Check, Plus, X } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CUE_TTL_MS, type CoachCue } from '@shared/live-coach/types'

const BUTTON =
  'no-drag cl-focus inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium'

/** The 20 s hairline runs down once per card. Static (full) under reduced motion or without the Web Animations API. */
function runHairline(el: HTMLDivElement | null): void {
  if (!el || typeof el.animate !== 'function') return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  el.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], {
    duration: CUE_TTL_MS,
    easing: 'linear',
    fill: 'forwards'
  })
}

/** A chip, the line to say in quotes, a short why and two obvious buttons. Enter on the card is Used it, Escape is Skip. */
export function CueCard({
  cue,
  onDone,
  onNotUseful,
  onAction
}: {
  cue: CoachCue
  onDone(): void
  onNotUseful(): void
  /** A suggested action's confirm button. Only a click sends it; Enter never does. Without it the cue has no button for it. */
  onAction?(): void
}): JSX.Element {
  const action = cue.action
  return (
    <div
      role="status"
      aria-live="polite"
      tabIndex={0}
      data-cue-card
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onNotUseful()
        } else if (e.key === 'Enter' && e.target === e.currentTarget && !action) {
          e.preventDefault()
          onDone()
        }
      }}
      className="no-drag cl-focus fade-up glass-strong relative flex flex-col gap-3 overflow-hidden rounded-[14px] px-4 py-3.5"
    >
      <span className="w-fit rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-[color:var(--color-ink-2)]">
        {cue.chip}
      </span>
      <p className="font-serif text-[16px] italic leading-snug text-[color:var(--color-ink)]">{`“${cue.say}”`}</p>
      <p className="text-[12px] leading-snug text-[color:var(--color-ink-2)]">{cue.why}</p>
      {action && (
        <p className="text-[13px] leading-snug text-[color:var(--color-ink)]" data-cue-action-preview>
          {action.preview}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {action ? (
          onAction && (
            <button
              type="button"
              onClick={onAction}
              className={`${BUTTON} bg-[var(--cl-primary)] text-white hover:opacity-90`}
            >
              <Plus size={15} aria-hidden="true" />
              {LIVE_COACH_COPY.sources.actionButton.replace('{label}', () => action.connectionLabel)}
            </button>
          )
        ) : (
          <button
            type="button"
            aria-keyshortcuts="Enter"
            onClick={onDone}
            className={`${BUTTON} bg-[var(--cl-primary)] text-white hover:opacity-90`}
          >
            <Check size={15} aria-hidden="true" />
            {LIVE_COACH_COPY.buttons.done}
          </button>
        )}
        <button
          type="button"
          aria-keyshortcuts="Escape"
          onClick={onNotUseful}
          className={`${BUTTON} bg-white/10 text-[color:var(--color-ink)] hover:bg-white/15`}
        >
          <X size={15} aria-hidden="true" />
          {LIVE_COACH_COPY.buttons.notUseful}
        </button>
      </div>
      <div
        ref={runHairline}
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[var(--cl-primary)]"
      />
    </div>
  )
}
