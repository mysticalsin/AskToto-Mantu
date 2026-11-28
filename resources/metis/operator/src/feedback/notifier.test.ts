import { describe, expect, it } from 'vitest'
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

  it('sends a content-free message and the console link', async () => {
    const sent: unknown[] = []
    const notify = emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test',
      OPERATOR_PUBLIC_URL: 'https://operator.example.test'
    })
    await notify.notify(NOTICE)
    expect(sent).toEqual([
      {
        to: 'owner@example.test',
        subject: 'Métis: new bug report',
        text: 'A report is waiting in the Operator inbox.\nhttps://operator.example.test/#feedback'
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
        text: 'A report is waiting in the Operator inbox.'
      }
    ])
  })

  it('is a no-op when the binding or the recipient is absent', async () => {
    const sent: unknown[] = []
    await emailNotifier({}).notify(NOTICE)
    await emailNotifier({ FEEDBACK_MAIL: binding(sent) }).notify(NOTICE)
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

  it('does not send when the recipient contains a line break', async () => {
    const sent: unknown[] = []
    await emailNotifier({
      FEEDBACK_MAIL: binding(sent),
      FEEDBACK_NOTIFY_TO: 'owner@example.test\nBcc: other@example.test'
    }).notify(NOTICE)
    expect(sent).toEqual([])
  })
})
