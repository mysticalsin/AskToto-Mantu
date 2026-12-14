import { findDatePhrase } from '@shared/live-coach/checklist'
import type { CaptureItem } from '@shared/live-coach/types'

/**
 * Plain-text actions for a commitment the coach noted. Nothing here is sent: each result is shown to the person first.
 * The quote is the commitment as it was said. No recipient, owner or date is made up.
 */
export function emailDraftFor(c: CaptureItem, meetingTitle: string | null): { subject: string; body: string } {
  const intro =
    c.by === 'you'
      ? 'Following our call, here is what I said I would do:'
      : c.by === 'them'
        ? 'Following our call, here is what I noted from your side:'
        : 'Following our call, here is what I noted:'
  return {
    subject: meetingTitle ? `Follow-up: ${meetingTitle}` : 'Follow-up',
    body: `${intro}\n\n"${c.text}"\n\nTell me if I missed anything.`
  }
}

export function teamsMessageFor(c: CaptureItem): string {
  const lead = c.by === 'them' ? 'Following up on our call, I noted from your side:' : 'Following up on our call:'
  return `${lead} "${c.text}" Tell me if I missed anything.`
}

export function agendaLineFor(c: CaptureItem): string {
  const label = c.by === 'them' && c.ownerName ? c.ownerName : c.by
  return label === null ? `Follow up: ${c.text}` : `Follow up: ${c.text} (${label})`
}

export function actionItemFor(
  c: CaptureItem,
  youLabel: string
): { text: string; owner: string | null; dueText: string | null } {
  const owner = c.by === 'you' ? youLabel : c.by === 'them' ? (c.ownerName ?? null) : null
  return { text: c.text, owner, dueText: findDatePhrase(c.text) }
}
