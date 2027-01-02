import { afterEach, describe, expect, it, vi } from 'vitest'
import * as quitFlush from './quit-flush'
import type { NavigationGuardService } from './navigation-guard'

// Read through a cast so this file also compiles against the code these cases were written to change.
const meeting = { current: 1 }
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const ask = (guard: NavigationGuardService, waiting: boolean, start: () => void): boolean =>
  (
    quitFlush as unknown as {
      askBeforeDroppingSpeech: (
        guard: NavigationGuardService,
        waiting: boolean,
        meeting: { current: number },
        start: () => void
      ) => boolean
    }
  ).askBeforeDroppingSpeech(guard, waiting, meeting, start)

function guard(choice: 'save' | 'cancel') {
  const request = vi.fn(async (_input: { message?: string; kind?: string; startsMeeting?: boolean }) => choice)
  return { request, service: { request } as unknown as NavigationGuardService }
}
const waitingSeconds = (seconds: number): void => vi.stubGlobal('window', { __metisWaitingSpeechSeconds: seconds })

afterEach(async () => {
  await settle() // an open question is answered before the next case
  vi.unstubAllGlobals()
})

describe('a new meeting asked for while the last one still has speech without text', () => {
  it('starts nothing and names what would be lost, until the person agrees', async () => {
    waitingSeconds(14)
    const g = guard('cancel')
    const start = vi.fn()
    expect(ask(g.service, true, start)).toBe(true)
    await vi.waitFor(() => expect(g.request).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(g.request.mock.calls[0][0].message).toContain('14 seconds')
    // "Start anyway" must mint the meeting-start activation, or main refuses the meeting it asked for.
    expect(g.request.mock.calls[0][0]).toMatchObject({ kind: 'confirm', startsMeeting: true })
    expect(start).not.toHaveBeenCalled()
  })

  it('starts once after a yes, without asking a second time', async () => {
    waitingSeconds(14)
    const g = guard('save')
    const asked: boolean[] = []
    const start = vi.fn(() => void asked.push(ask(g.service, true, start)))
    expect(ask(g.service, true, start)).toBe(true)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    expect(asked).toEqual([false])
    expect(g.request).toHaveBeenCalledTimes(1)
    // The yes was for that start only.
    expect(ask(g.service, true, () => {})).toBe(true)
  })

  it('asks once however often the person presses, and can ask again after a no', async () => {
    waitingSeconds(14)
    const g = guard('cancel')
    const start = vi.fn()
    expect([ask(g.service, true, start), ask(g.service, true, start)]).toEqual([true, true])
    await settle()
    expect(g.request).toHaveBeenCalledTimes(1)
    expect(ask(g.service, true, start)).toBe(true)
    await settle()
    expect(g.request).toHaveBeenCalledTimes(2)
    expect(start).not.toHaveBeenCalled()
  })

  it('a yes given after another meeting started does nothing', async () => {
    waitingSeconds(14)
    const g = guard('save')
    const start = vi.fn()
    expect(ask(g.service, true, start)).toBe(true)
    meeting.current += 1
    await settle()
    expect(g.request).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
  })

  it('does not ask when nothing would be lost', () => {
    const g = guard('save')
    waitingSeconds(0)
    expect(ask(g.service, true, () => {})).toBe(false)
    waitingSeconds(14)
    expect(ask(g.service, false, () => {})).toBe(false)
    expect(g.request).not.toHaveBeenCalled()
  })
})
