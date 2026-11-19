import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { TextButton } from '../ui'
import { SPEAKER_COPY } from './speaker-copy'

export interface SpeakerRenamePopoverProps {
  scope: SpeakerScope
  /** The label being renamed, as the transcript shows it. */
  from: string
  /** Closes the popover; the chip puts focus back on itself. */
  onClose: () => void
  /** The app accepted the rename: the screen applies it to the lines it shows. */
  onRenamed: (change: { from: string; to: string }) => void
}

const nothing = (): void => undefined

/** Seam: the popover's frame with no behaviour yet (the field, the box and the buttons do nothing). */
export function SpeakerRenamePopover({ onClose }: SpeakerRenamePopoverProps): JSX.Element {
  return (
    <div
      role="dialog"
      aria-label={SPEAKER_COPY.popoverTitle}
      onKeyDown={nothing}
      className="no-drag absolute left-0 top-full z-30"
    >
      <input type="text" value="" onChange={nothing} onKeyDown={nothing} aria-label={SPEAKER_COPY.inputLabel} />
      <input type="checkbox" checked={false} onChange={nothing} />
      <TextButton onClick={onClose}>{SPEAKER_COPY.cancel}</TextButton>
      <TextButton onClick={nothing}>{SPEAKER_COPY.save}</TextButton>
    </div>
  )
}
