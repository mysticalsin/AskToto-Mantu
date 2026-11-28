/** Content-free owner mail. The send_email call shape is assumed until O-FB-5: `{ to, subject, text }`. */

export const NOTIFY_COALESCE_MS = 15 * 60 * 1000

const KINDS = new Set(['bug', 'feature', 'feedback', 'crash'])

export interface FeedbackNotice {
  kind: string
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
      const to = env.FEEDBACK_NOTIFY_TO?.trim() ?? ''
      if (!mail || !to || /[\r\n]/.test(to)) return
      const kind = KINDS.has(notice.kind) ? notice.kind : 'feedback'
      const link = inboxLink(env.OPERATOR_PUBLIC_URL)
      const text = link
        ? `A report is waiting in the Operator inbox.\n${link}`
        : 'A report is waiting in the Operator inbox.'
      await mail.send({ to, subject: `Métis: new ${kind} report`, text })
    }
  }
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
