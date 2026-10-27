import { otherModeLabel, useActiveMode } from '../lib/active-mode'

/**
 * Names the mode an answer was asked in when the mode has since changed, so a request that finished after a switch
 * is never mistaken for an answer shaped by the current mode. Renders nothing when the modes match.
 */
export function OtherModeNote({ modeId }: { modeId: string | undefined }): JSX.Element | null {
  const label = otherModeLabel(modeId, useActiveMode())
  if (!label) return null
  return (
    <div
      data-testid="other-mode-note"
      className="mb-1.5 w-fit rounded-full border border-[var(--color-hair)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]"
    >
      Asked in {label} mode
    </div>
  )
}
