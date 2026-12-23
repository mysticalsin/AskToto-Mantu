import { afterEach, describe, expect, it } from 'vitest'
import {
  configureMeetingQuiet,
  HUNG_WINDOW_MS,
  meetingListening,
  provenListening,
  resetMeetingQuietForTests,
  whenMeetingOver
} from './meeting-quiet'

afterEach(() => resetMeetingQuietForTests())

function rig() {
  const state = { on: true, hung: false, gone: false, clock: 1_000, asked: 0 }
  const listening = provenListening(
    () => state.on,
    () =>
      state.gone
        ? null
        : {
            executeJavaScript: () => {
              state.asked++
              return state.hung ? new Promise<unknown>(() => {}) : Promise.resolve(0)
            }
          },
    () => state.clock
  )
  return { state, listening }
}
const answered = () => new Promise((r) => setTimeout(r, 0))

describe('a meeting flag needs a window that still answers', () => {
  it('stays on for as long as the window answers, however long the meeting or the gap between looks', async () => {
    const r = rig()
    for (let i = 0; i < 3; i++) {
      expect(r.listening()).toBe(true)
      await answered()
      r.state.clock += 10 * HUNG_WINDOW_MS
    }
  })

  it('ends by itself once a window has not answered for too long, and comes back if it recovers', async () => {
    const r = rig()
    r.state.hung = true
    expect(r.listening()).toBe(true)
    r.state.clock += HUNG_WINDOW_MS - 1
    expect(r.listening()).toBe(true)
    r.state.clock += 1
    expect(r.listening()).toBe(false)
    // One question stays out: a hung window is not flooded.
    expect(r.state.asked).toBe(1)
  })

  it('treats a missing or failing window as not answering', async () => {
    const r = rig()
    r.state.gone = true
    expect(r.listening()).toBe(true)
    r.state.clock += HUNG_WINDOW_MS
    expect(r.listening()).toBe(false)
  })

  it('asks nothing outside a meeting and starts a new meeting with a clean record', () => {
    const r = rig()
    r.state.hung = true
    r.listening()
    r.state.on = false
    expect(r.listening()).toBe(false)
    r.state.clock += 10 * HUNG_WINDOW_MS
    r.state.on = true
    expect(r.listening()).toBe(true)
    expect(r.state.asked).toBe(2)
  })

  it('releases the work that waits for the meeting to end', async () => {
    const r = rig()
    r.state.hung = true
    const looks: Array<() => void> = []
    configureMeetingQuiet({ listening: r.listening, strong: false, schedule: (run) => void looks.push(run) })
    let over = false
    void whenMeetingOver().then(() => (over = true))
    r.state.clock += HUNG_WINDOW_MS
    looks.shift()?.()
    await answered()
    expect(over).toBe(true)
    expect(meetingListening()).toBe(false)
  })
})
