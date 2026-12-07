import { AlertTriangle, Check, Copy } from 'lucide-react'
import { copyText } from '../lib/copy-text'
import { TextButton } from './ui'

export type CopilotCopyFeedback = 'idle' | 'copied' | 'failed'

export interface CopilotCopyResult {
  readonly feedback: CopilotCopyFeedback
  readonly label: string
  readonly blocks: false
  readonly ms: number
}

const IDLE: CopilotCopyResult = { feedback: 'idle', label: 'Copy suggestion', blocks: false, ms: 0 }

/**
 * Copy the suggestion the person is looking at. A rejected write becomes a result, never a thrown error
 * and never a success label. `blocks` stays false: the card keeps working while the note is up.
 */
export async function resolveCopilotCopy(
  text: string | null | undefined,
  clipboard: { writeText(text: string): Promise<void> }
): Promise<CopilotCopyResult> {
  if (!text) return IDLE
  const failure = await copyText(text, clipboard)
  if (failure === null) return { feedback: 'copied', label: 'Copied', blocks: false, ms: 1500 }
  return { feedback: 'failed', label: 'Copy failed', blocks: false, ms: 2000 }
}

/** Visible copy state for the suggestion card. Success reads Copied. Failure is a short status, not a dialog. */
export function CopilotCopyControl({
  feedback,
  onClick
}: {
  feedback: CopilotCopyFeedback
  onClick: () => void
}): JSX.Element {
  const label = feedback === 'copied' ? 'Copied' : feedback === 'failed' ? 'Copy failed' : 'Copy suggestion'
  return (
    <TextButton ariaLabel={label} onClick={onClick}>
      {feedback === 'copied' ? (
        <Check size={11} className="text-[var(--color-success)]" />
      ) : feedback === 'failed' ? (
        <AlertTriangle size={11} className="text-[var(--color-danger)]" />
      ) : (
        <Copy size={11} />
      )}
      {feedback === 'idle' ? null : <span role="status">{label}</span>}
    </TextButton>
  )
}
