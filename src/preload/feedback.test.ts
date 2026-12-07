import { describe, expect, it, vi } from 'vitest'
import { FEEDBACK_IPC } from '@shared/feedback-ipc'
import { createFeedbackPreloadApi } from './feedback'

describe('feedback preload bridge', () => {
  it('invokes only the feedback channels and subscribes to open', () => {
    const handlers = new Map<string, (event: unknown, payload: unknown) => void>()
    const invoke = vi.fn(async (channel: string) => channel)
    const ipc = {
      invoke,
      on: (channel: string, handler: (event: unknown, payload: unknown) => void) => {
        handlers.set(channel, handler)
      },
      removeListener: vi.fn()
    }
    const api = createFeedbackPreloadApi(ipc as never)
    const input = {
      draftId: '11111111-1111-4111-8111-111111111111',
      kind: 'bug' as const,
      text: 'hi',
      includeLogs: true,
      includeScreenshot: false
    }
    void api.feedbackBegin()
    void api.feedbackPreview(input)
    void api.feedbackSend(input)
    void api.feedbackSave(input)
    void api.feedbackCancel({ draftId: input.draftId })
    void api.feedbackCrashOffer()
    void api.feedbackCrashAck()
    const channels = invoke.mock.calls.map((call) => call[0])
    expect(channels).toEqual([
      FEEDBACK_IPC.begin,
      FEEDBACK_IPC.preview,
      FEEDBACK_IPC.send,
      FEEDBACK_IPC.save,
      FEEDBACK_IPC.cancel,
      FEEDBACK_IPC.crashOffer,
      FEEDBACK_IPC.crashAck
    ])
    const seen: unknown[] = []
    const stop = api.onFeedbackOpen((hint) => seen.push(hint))
    handlers.get(FEEDBACK_IPC.open)?.({}, { kind: 'crash' })
    expect(seen).toEqual([{ kind: 'crash' }])
    stop()
    expect(ipc.removeListener).toHaveBeenCalled()
  })
})
