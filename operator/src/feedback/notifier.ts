/** Owner notification mail for incoming feedback reports. Supports multiple canonical recipients. */
import { DEFAULT_FEEDBACK_EMAIL_CSV, parseFeedbackRecipients } from '../../../src/shared/feedback-recipients'

export const NOTIFY_COALESCE_MS = 15 * 60 * 1000

const KINDS = new Set(['bug', 'feature', 'feedback', 'crash'])
const EXCERPT_MAX_CHARS = 240

export interface FeedbackNotice {
  kind: string
  /** Optional already-scrubbed short excerpt for owner triage. */
  excerpt?: string
}

export interface FeedbackMailMessage {
  to: string
  subject: string
  text: string
}

export interface FeedbackMailBinding {
  send(message: FeedbackMailMessage): Promise<unknown>
}

export interface FeedbackMailEnv {
  FEEDBACK_MAIL?: FeedbackMailBinding
  FEEDBACK_NOTIFY_TO?: string
  OPERATOR_PUBLIC_URL?: string
}

export interface FeedbackNotifier {
  notify(notice: FeedbackNotice): Promise<void>
}

export function emailNotifier(env: FeedbackMailEnv): FeedbackNotifier {
  return {
    async notify(notice) {
      const mail = env.FEEDBACK_MAIL
      if (!mail) return
      const recipients = resolveNotifyRecipients(env.FEEDBACK_NOTIFY_TO)
      if (recipients.length === 0) return
      const kind = KINDS.has(notice.kind) ? notice.kind : 'feedback'
      const link = inboxLink(env.OPERATOR_PUBLIC_URL)
      const excerpt = sanitizeExcerpt(notice.excerpt)
      const lines = [`A ${kind} report is waiting in the Operator inbox.`]
      if (excerpt) lines.push(`Summary: ${excerpt}`)
      if (link) lines.push(`Approve & create agent ticket: ${link}`)
      const text = lines.join('\n')
      const subject = `Métis: new ${kind} report`
      for (const to of recipients) {
        await mail.send({ to, subject, text })
      }
    }
  }
}

function resolveNotifyRecipients(raw: string | undefined): string[] {
  if (raw === undefined) return parseFeedbackRecipients(DEFAULT_FEEDBACK_EMAIL_CSV)
  if (raw.trim() === '') return []
  return parseFeedbackRecipients(raw)
}

function sanitizeExcerpt(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const flat = raw.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > EXCERPT_MAX_CHARS ? `${flat.slice(0, EXCERPT_MAX_CHARS - 3)}...` : flat
}

/** A link is included only for an http(s) origin with no userinfo. Anything else is omitted. */
function inboxLink(raw: string | undefined): string | null {
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  return `${url.origin}/#feedback`
}
