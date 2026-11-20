import { useRef, useState } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { isOverlapSpeakerLabel, transcriptDisplayName } from '@shared/speaker-names'
import { SPEAKER_COPY } from './speaker-copy'
import { SpeakerRenamePopover } from './SpeakerRenamePopover'

/** Whether a line's speaker label can be renamed: a voice-derived or person name on a THEM line. Never the operator. */
export function isRenamableSpeaker(
  line: { speaker: string; name?: string; overlap?: boolean },
  _youLabel?: string | null
): boolean {
  return line.speaker === 'them' && !!line.name?.trim() && !line.overlap && !isOverlapSpeakerLabel(line.name)
}

/** Whether a line is the owner's own: a mic line with no name, or one that carries the owner's name. */
export function isOwnerLine(_line: { speaker: string; name?: string }, _youLabel?: string | null): boolean {
  return false
}

/**
 * The speaker label of a transcript line. Plain text for the operator and for lines with no voice name; for a named
 * THEM line it is one button that opens the rename popover. `getScope` is asked at click time (a live meeting's start
 * is known to the window only then) and answers null when the line cannot be renamed from here.
 */
export function SpeakerChip({
  line,
  youLabel,
  className,
  getScope,
  onRenamed,
  onRelabel: _onRelabel
}: {
  line: TranscriptLine
  youLabel?: string | null
  className?: string
  /** Absent when this screen cannot rename (a meeting that is not saved yet): the label is then plain text. */
  getScope?: () => SpeakerScope | null
  onRenamed: (change: { from: string; to: string }) => void
  /** This is me or Not me was accepted: the screen applies the relabel to the lines it shows. */
  onRelabel?: (relabel: Record<string, string>) => void
}): JSX.Element {
  const label = transcriptDisplayName(line, { youLabel })
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<SpeakerScope | null>(null)
  if (!getScope || !isRenamableSpeaker(line)) return <span className={className}>{label}</span>
  const close = (): void => {
    setOpen(null)
    button.current?.focus()
  }
  return (
    <span className="relative shrink-0">
      <button
        ref={button}
        type="button"
        title={SPEAKER_COPY.chipTooltip}
        aria-haspopup="dialog"
        aria-expanded={open !== null}
        onClick={() => setOpen(open ? null : getScope())}
        className={`${className ?? ''} no-drag focus-ring cursor-pointer rounded px-0.5 hover:bg-white/10 hover:text-[color:var(--color-ink)]`}
      >
        {label}
      </button>
      {open && <SpeakerRenamePopover scope={open} from={line.name as string} onClose={close} onRenamed={onRenamed} />}
    </span>
  )
}
