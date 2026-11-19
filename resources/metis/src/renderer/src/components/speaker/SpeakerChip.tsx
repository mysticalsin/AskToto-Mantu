import type { TranscriptLine } from '@shared/ipc'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { isOverlapSpeakerLabel, transcriptDisplayName } from '@shared/speaker-names'

/** Whether a line's speaker label can be renamed: a voice-derived or person name on a THEM line. Never the operator. */
export function isRenamableSpeaker(line: { speaker: string; name?: string; overlap?: boolean }): boolean {
  return line.speaker === 'them' && !!line.name?.trim() && !line.overlap && !isOverlapSpeakerLabel(line.name)
}

/**
 * The speaker label of a transcript line. Seam: plain text for every line; the rename button comes with the popover.
 */
export function SpeakerChip({
  line,
  youLabel,
  className
}: {
  line: TranscriptLine
  youLabel?: string | null
  className?: string
  /** Absent when this screen cannot rename (a meeting that is not saved yet): the label is then plain text. */
  getScope?: () => SpeakerScope | null
  onRenamed: (change: { from: string; to: string }) => void
}): JSX.Element {
  return <span className={className}>{transcriptDisplayName(line, { youLabel })}</span>
}
