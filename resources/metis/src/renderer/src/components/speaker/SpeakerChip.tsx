import { useRef, useState } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { isOverlapSpeakerLabel, transcriptDisplayName } from '@shared/speaker-names'
import { SPEAKER_COPY } from './speaker-copy'
import { SpeakerRenamePopover } from './SpeakerRenamePopover'

/** Whether a line is the owner's own: a mic line with no name, or one that carries the onboarding name. */
export function isOwnerLine(line: { speaker: string; name?: string }, youLabel?: string | null): boolean {
  if (line.speaker !== 'you') return false
  const name = line.name?.trim() ?? ''
  if (!name || name === 'You') return true
  const you = youLabel?.trim() ?? ''
  if (!you) return false
  if (name === you) return true
  const head = you.split(' · ')[0]?.trim() ?? ''
  return head.length > 0 && name === head
}

/** Whether a line's speaker label can be renamed: a named room voice, including one heard on the mic. */
export function isRenamableSpeaker(
  line: { speaker: string; name?: string; overlap?: boolean },
  youLabel?: string | null
): boolean {
  if (line.overlap || isOverlapSpeakerLabel(line.name) || !line.name?.trim()) return false
  if (line.speaker === 'them') return true
  return line.speaker === 'you' && !isOwnerLine(line, youLabel)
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
  onRelabel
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
  const ownerLine = isOwnerLine(line, youLabel)
  if (!getScope || (!ownerLine && !isRenamableSpeaker(line, youLabel))) return <span className={className}>{label}</span>
  const close = (): void => {
    setOpen(null)
    button.current?.focus()
  }
  return (
    <span className="relative shrink-0">
      <button
        ref={button}
        type="button"
        title={ownerLine ? SPEAKER_COPY.ownerChipTooltip : SPEAKER_COPY.chipTooltip}
        aria-haspopup="dialog"
        aria-expanded={open !== null}
        onClick={() => {
          const scope = getScope()
          setOpen(open || !scope ? null : scope)
        }}
        className={`${className ?? ''} no-drag focus-ring cursor-pointer rounded px-0.5 hover:bg-white/10 hover:text-[color:var(--color-ink)]`}
      >
        {label}
      </button>
      {open && (
        <SpeakerRenamePopover
          scope={open}
          from={line.name?.trim() || label}
          mic={line.speaker === 'you' && !ownerLine}
          owner={ownerLine}
          onClose={close}
          onRenamed={onRenamed}
          onRelabel={onRelabel}
        />
      )}
    </span>
  )
}
