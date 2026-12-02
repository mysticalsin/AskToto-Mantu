import { describe, expect, it } from 'vitest'
import { DEFAULT_FEEDBACK_RECIPIENTS } from '../../../src/shared/feedback-recipients'
import { emailNotifier, NOTIFY_COALESCE_MS, type FeedbackMailBinding, type FeedbackNotice } from './notifier'

const NOTICE: FeedbackNotice = { kind: 'bug' }

function binding(sent: unknown[]): FeedbackMailBinding {
  return {
    async send(message) {
      sent.push(message)
    }
  }
}

describe('feedback email notifier', () => {
  it('coalesces on a 15 minute window', () => {
    expect(NOTIFY_COALESCE_MS).toBe(15 * 60 * 1000)
  })

  it('defaults to canonical Mantu recipients when FEEDBACK_NOTIFY_TO is undefined', async () => {
    const sent: Array<{ to: string; subject: string; text: string }> = []
    const notify = emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      OPERATOR_PUBLIC_URL: 'https://operator.example.test'
    })
    await notify.notify({ kind: 'crash', excerpt: 'Overlay froze on wake' })
    expect(sent.map((m) => m.to)).toEqual([...DEFAULT_FEEDBACK_RECIPIENTS])
    for (const msg of sent) {
      expect(msg.subject).toBe('Métis: new crash report')
      expect(msg.text).toContain('A crash report is waiting in the Operator inbox.')
      expect(msg.text).toContain('Summary: Overlay froze on wake')
      expect(msg.text).toContain('Approve & create agent ticket: https://operator.example.test/#feedback')
    }
  })

  it('sends to one or multiple comma-separated recipients with the approval link', async () => {
    const sent: unknown[] = []
    const notify = emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test, second@example.test',
      OPERATOR_PUBLIC_URL: 'https://operator.example.test'
    })
    await notify.notify(NOTICE)
    expect(sent).toEqual([
      {
        to: 'owner@example.test',
        subject: 'Métis: new bug report',
        text: 'A bug report is waiting in the Operator inbox.\nApprove & create agent ticket: https://operator.example.test/#feedback'
      },
      {
        to: 'second@example.test',
        subject: 'Métis: new bug report',
        text: 'A bug report is waiting in the Operator inbox.\nApprove & create agent ticket: https://operator.example.test/#feedback'
      }
    ])
    expect(JSON.stringify(sent)).not.toContain('device')
    expect(JSON.stringify(sent)).not.toContain('reportId')
  })

  it('omits the link when the public URL is absent', async () => {
    const sent: unknown[] = []
    await emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test'
    }).notify({ kind: 'crash' })
    expect(sent).toEqual([
      {
        to: 'owner@example.test',
        subject: 'Métis: new crash report',
        text: 'A crash report is waiting in the Operator inbox.'
      }
    ])
  })

  it('is a no-op when the binding is absent or FEEDBACK_NOTIFY_TO is explicitly blank', async () => {
    const sent: unknown[] = []
    await emailNotifier({}).notify(NOTICE)
    await emailNotifier({ FEEDBACK_MAIL: binding(sent), FEEDBACK_NOTIFY_TO: '' }).notify(NOTICE)
    await emailNotifier({ FEEDBACK_MAIL: binding(sent), FEEDBACK_NOTIFY_TO: '   ' }).notify(NOTICE)
    await emailNotifier({ FEEDBACK_NOTIFY_TO: 'owner@example.test' }).notify(NOTICE)
    expect(sent).toEqual([])
  })

  it('drops a public URL that is not http(s) or that carries credentials', async () => {
    const sent: unknown[] = []
    await emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test',
      OPERATOR_PUBLIC_URL: 'https://user:secret@operator.example.test/inbox'
    }).notify({ kind: 'feature' })
    expect(JSON.stringify(sent[0])).not.toContain('secret')
    expect(JSON.stringify(sent[0])).not.toContain('http')
  })

  it('does not send when any recipient contains a line break or invalid email', async () => {
    const sent: unknown[] = []
    await emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test\nBcc: other@example.test'
    }).notify(NOTICE)
    await emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test, not-an-email'
    }).notify(NOTICE)
    expect(sent).toEqual([])
  })
})
