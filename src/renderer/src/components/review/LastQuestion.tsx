import { useId } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import { answerEnding } from '../../lib/ask-types'
import type { AskedQuestion } from '../../lib/useLastQuestion'
import { AgentStatus } from '../AgentStatus'
import { Markdown } from '../Markdown'
import { useRecapAnnouncement } from './ReviewActions'

export type { AskedQuestion }

export const SECTION_LABEL = [
  'mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide',
  'text-[color:var(--color-ink-3)]'
].join(' ')

/** The answer to a question asked just before Stop, above the summary. */
export function LastQuestion({ asked }: { asked: AskedQuestion }): JSX.Element {
  const { question, answer } = asked
  const label = useId()
  // Until the first token the run still holds the previous answer's text.
  const text = answer.awaitingFirst ? '' : answer.text
  const announcement = useRecapAnnouncement(answer.streaming, text, !!answer.error)
  return (
    <section aria-labelledby={label} data-review-last-question="">
      <div id={label} className={SECTION_LABEL}>
        <MessageCircleQuestion size={12} /> Your last question
      </div>
      <p className="m-0 mb-1.5 text-[12px] text-[color:var(--color-ink-2)]">{question}</p>
      {announcement ? (
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
      ) : null}
      {text && <Markdown>{text}</Markdown>}
      {answer.streaming && <AgentStatus kind="writing" />}
      {answerEnding(answer) === 'stopped' && (
        <p role="status" className="m-0 text-[12px] text-[color:var(--color-ink-3)]">
          {text ? 'Stopped. Partial answer.' : 'Stopped before an answer.'}
        </p>
      )}
      {answer.error && (
        <p role="alert" className="m-0 text-[13px] text-[var(--color-danger)]">
          {answer.error}
        </p>
      )}
    </section>
  )
}
