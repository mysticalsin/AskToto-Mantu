import { Check, Eye, EyeOff, NotebookPen, Plus, X } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'

export interface FloatingScratchpadViewProps {
  open: boolean
  notes: string[]
  /** Notes that belong to no meeting. */
  earlier: string[]
  draft: string
  saving: boolean
  savedFlag: boolean
  /** The window is kept out of screen capture right now. */
  hidden: boolean
  className?: string
  onToggleOpen: () => void
  onClose: () => void
  onDraftChange: (value: string) => void
  onAddBullet: () => void | Promise<void>
  onRemoveBullet: (index: number) => void | Promise<void>
  onRemoveEarlier: (index: number) => void
}

/** One list of notes, each with its own Remove button. */
function NoteList({
  notes,
  name,
  onRemove
}: {
  notes: string[]
  name: string
  onRemove: (index: number) => void | Promise<void>
}): JSX.Element | null {
  if (notes.length === 0) return null
  return (
    <ul className="mb-2 flex max-h-[150px] flex-col gap-1 overflow-y-auto pr-0.5">
      {notes.map((item, index) => (
        <li
          key={`${index}-${item.slice(0, 16)}`}
          className="group flex items-start gap-1.5 rounded-[var(--radius-sm)] bg-[var(--color-chip-wash-quiet)] px-2 py-1 text-[12px] text-[color:var(--color-ink-2)]"
        >
          <span aria-hidden="true" className="mt-0.5 text-[color:var(--color-accent-text)]">
            -
          </span>
          <span className="min-w-0 flex-1 break-words leading-snug">{item}</span>
          <button
            type="button"
            aria-label={`Remove ${name} ${index + 1}`}
            onClick={() => void onRemove(index)}
            className="no-drag focus-ring shrink-0 rounded p-0.5 text-[color:var(--color-ink-3)] opacity-70 hover:text-[color:var(--color-danger)] hover:opacity-100"
          >
            <X size={11} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The pad for live meetings. No state of its own, so surfaces such as CoachEdgeSurface stay hook-free. */
export function FloatingScratchpadView({
  open,
  notes,
  earlier,
  draft,
  saving,
  savedFlag,
  hidden,
  className = '',
  onToggleOpen,
  onClose,
  onDraftChange,
  onAddBullet,
  onRemoveBullet,
  onRemoveEarlier
}: FloatingScratchpadViewProps): JSX.Element {
  const count = notes.length + earlier.length
  return (
    <div className={['no-drag flex flex-col items-end gap-1.5', className].join(' ')}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? 'Hide meeting scratchpad' : 'Open meeting scratchpad'}
        onClick={onToggleOpen}
        className={[
          'no-drag focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-pill)]',
          'border border-[var(--color-hair)] bg-[var(--glass-fill)] px-2.5 py-1 text-[12px] font-medium',
          'text-[color:var(--color-ink-2)] transition-transform duration-[var(--duration-hover)]',
          'hover:scale-[1.02] hover:text-[color:var(--color-ink)]'
        ].join(' ')}
      >
        <NotebookPen size={13} aria-hidden="true" className="text-[color:var(--color-accent-text)]" />
        <span>Scratchpad</span>
        {count > 0 && (
          <span className="rounded-full bg-[var(--color-accent-soft)] px-1.5 text-[11px] font-semibold text-[color:var(--color-accent-text)]">
            {count}
          </span>
        )}
      </button>

      {open && (
        <section
          aria-label="Meeting scratchpad"
          className={[
            'w-[288px] rounded-[var(--radius-lg)] border border-[var(--color-hair-strong)]',
            'bg-[var(--glass-fill-elevated)] p-3 shadow-[var(--shadow-panel)]',
            'transition-opacity duration-[var(--duration-panel)]'
          ].join(' ')}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[color:var(--color-ink-3)]">
              {hidden ? (
                <EyeOff size={12} aria-hidden="true" className="text-[color:var(--color-accent-text)]" />
              ) : (
                <Eye size={12} aria-hidden="true" className="text-[color:var(--color-accent-text)]" />
              )}
              <span>{hidden ? 'Hidden from screen share' : LIVE_COACH_COPY.unprotected.text}</span>
            </div>
            {savedFlag && !saving && (
              <span
                role="status"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[color:var(--color-success)]"
              >
                <Check size={11} aria-hidden="true" /> Saved
              </span>
            )}
          </div>

          <NoteList notes={notes} name="note" onRemove={onRemoveBullet} />

          {earlier.length > 0 && (
            <div>
              <p className="mb-1 text-[11px] font-medium text-[color:var(--color-ink-3)]">
                From before notes were saved with their meeting
              </p>
              <NoteList notes={earlier} name="earlier note" onRemove={onRemoveEarlier} />
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void onAddBullet()
                } else if (e.key === 'Escape') {
                  onClose()
                }
              }}
              placeholder="Add a note..."
              aria-label="New scratchpad bullet"
              className={[
                'no-drag focus-ring min-w-0 flex-1 rounded-[var(--radius-sm)]',
                'border border-[var(--color-hair)] bg-[var(--color-mark-note)] px-2 py-1',
                'text-[12px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)]'
              ].join(' ')}
            />
            <button
              type="button"
              disabled={saving || !draft.trim()}
              onClick={() => void onAddBullet()}
              aria-label="Add scratchpad bullet"
              className={[
                'no-drag focus-ring inline-flex shrink-0 items-center justify-center rounded-[var(--radius-sm)]',
                'bg-[var(--color-accent)] p-1.5 text-[color:var(--color-ink)]',
                'transition-opacity duration-[var(--duration-hover)] hover:opacity-90 disabled:opacity-45'
              ].join(' ')}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
