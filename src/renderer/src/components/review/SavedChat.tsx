import { ArrowLeft, X } from 'lucide-react'
import type { RecallReadResult } from '@shared/ipc'
import { Markdown } from '../Markdown'
import { stripHiddenRecapSections } from '../recap-section-parser'
import { Chip } from '../ui'

export interface SavedChatProps {
  turns: NonNullable<RecallReadResult['chat']>
  meta?: { title: string; date: string }
  onDone?: () => void
}

/** A saved typed chat opened from History: each question and each answer apart, answers formatted as they were in
 *  the answer window. It is no meeting, so nothing of a meeting's page is here. */
export function SavedChat({ turns, meta, onDone }: SavedChatProps): JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-ui text-[15px] font-semibold text-[color:var(--color-ink)]" dir="auto">
            {meta?.title}
          </h2>
          <div className="mt-0.5 text-[12px] text-[color:var(--color-ink-3)]">{meta?.date}</div>
        </div>
        {onDone && (
          <button
            type="button"
            data-review-close=""
            aria-label="Close chat"
            title="Close chat (Esc)"
            onClick={onDone}
            className="no-drag focus-ring inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--color-hair-soft)] bg-white/[0.05] text-[color:var(--color-ink-2)] transition-colors hover:bg-white/[0.12] hover:text-[color:var(--color-ink)]"
          >
            <X size={13} strokeWidth={2.2} />
          </button>
        )}
      </div>
      <ol aria-label="Saved chat" className="flex flex-col gap-3">
        {turns.map((turn, index) =>
          turn.role === 'user' ? (
            <li
              key={index}
              dir="auto"
              className="ml-auto max-w-[85%] whitespace-pre-wrap break-words rounded-xl bg-white/[0.08] px-3 py-2 text-[13px] text-[color:var(--color-ink)]"
            >
              <span className="sr-only">You asked: </span>
              {turn.text}
            </li>
          ) : (
            <li key={index} className="min-w-0 text-[13px] text-[color:var(--color-ink-2)]">
              <span className="sr-only">Answer: </span>
              <Markdown>{stripHiddenRecapSections(turn.text)}</Markdown>
            </li>
          )
        )}
      </ol>
      {onDone && (
        <div className="flex justify-end">
          <Chip icon={ArrowLeft} onClick={onDone} variant="accent">
            Back to history
          </Chip>
        </div>
      )}
    </div>
  )
}
