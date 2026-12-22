import { KeyRound } from 'lucide-react'
import { nothingConnected } from '@shared/ask-routing'

export { CONNECT_AI_NOTICE } from '@shared/ask-routing'

/**
 * The "add your key" prompt under the bar: a quiet inline action, never a banner. It states what is missing
 * and opens the Settings place that fixes it. A small neutral glass chip (the overlay floats over any desktop,
 * so bare text would vanish on a light one), no accent fill and no full width: the question in the bar stays
 * the loudest thing on screen. It is a real button, so keyboard and screen-reader users reach it in order.
 */
export function ApiKeyPrompt({
  label,
  connections,
  onOpen
}: {
  label: string
  /** When given and nothing at all is connected, the prompt says so instead of naming one provider. */
  connections?: Parameters<typeof nothingConnected>[0]
  onOpen: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      data-api-key-prompt
      onClick={onOpen}
      className="no-drag focus-ring fade-up flex w-fit items-center gap-1.5 rounded-full border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] px-3 py-1 text-[12px] text-[color:var(--color-ink-2)] transition-colors hover:text-[color:var(--color-ink)]"
    >
      <KeyRound size={12} aria-hidden="true" />
      {connections && nothingConnected(connections) ? 'Connect an AI' : label}
    </button>
  )
}
