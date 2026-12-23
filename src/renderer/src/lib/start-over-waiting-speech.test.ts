import { afterEach, describe, expect, it, vi } from 'vitest'
import * as quitFlush from './quit-flush'
import type { NavigationGuardService } from './navigation-guard'

// Read through a cast so this file also compiles against the code these cases were written to change.
const ask = (guard: NavigationGuardService, waiting: boolean, start: () => void): boolean =>
  (
    quitFlush as unknown as {
      askBeforeDroppingSpeech: (guard: NavigationGuardService, waiting: boolean, start: () => void) => boolean
    }
  ).askBeforeDroppingSpeech(guard, waiting, start)

function guard(choice: 'save' | 'cancel') {
  const request = vi.fn(async (_input: { message?: string }) => choice)
  return { request, service: { request } as unknown as NavigationGuardService }
}
const waitingSeconds = (seconds: number): void => vi.stubGlobal('window', { __metisWaitingSpeechSeconds: seconds })

afterEach(() => vi.unstubAllGlobals())

describe('a new meeting asked for while the last one still has speech without text', () => {
  it('starts nothing and names what would be lost, until the person agrees', async () => {
    waitingSeconds(14)
    const g = guard('cancel')
    const start = vi.fn()
    expect(ask(g.service, true, start)).toBe(true)
    await vi.waitFor(() => expect(g.request).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(g.request.mock.calls[0][0].message).toContain('14 seconds')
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

  it('does not ask when nothing would be lost', () => {
    const g = guard('save')
    waitingSeconds(0)
    expect(ask(g.service, true, () => {})).toBe(false)
    waitingSeconds(14)
    expect(ask(g.service, false, () => {})).toBe(false)
    expect(g.request).not.toHaveBeenCalled()
  })
})
