import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MEETING_COUNTDOWN_STALE_MS, type MeetingCountdownNotice } from '@shared/meeting-countdown'
import {
  ackOnceVisible,
  dropStaleCountdown,
  followMeetingCountdown,
  MeetingCountdownToast,
  watchCountdownHidden
} from './MeetingCountdownToast'

describe('MeetingCountdownToast', () => {
  it('is a non-modal status naming the meeting, the seconds left and a Cancel button', () => {
    const html = renderToStaticMarkup(
      <MeetingCountdownToast countdown={{ subject: 'Sync', secondsLeft: 4 }} onCancel={vi.fn()} />
    )
    expect(html).toContain('role="status"')
    expect(html).toContain('Recording starts in 4 s: Sync')
    expect(html).toContain('>Cancel<')
    expect(html).not.toContain('role="alertdialog"')
  })

  it('names no meeting when the subject is withheld', () => {
    const html = renderToStaticMarkup(
      <MeetingCountdownToast countdown={{ subject: null, secondsLeft: 5 }} onCancel={vi.fn()} />
    )
    expect(html).toContain('Recording starts in 5 s')
    expect(html).not.toContain('null')
    expect(html).not.toContain('Recording starts in 5 s:')
  })

  it('renders nothing without a countdown', () => {
    expect(renderToStaticMarkup(<MeetingCountdownToast countdown={null} onCancel={vi.fn()} />)).toBe('')
  })
})

describe('followMeetingCountdown', () => {
  const setup = () => {
    let show: (n: MeetingCountdownNotice) => void = () => {}
    let end: (id: string) => void = () => {}
    const offShow = vi.fn()
    const offEnd = vi.fn()
    const set = vi.fn()
    const stop = followMeetingCountdown(
      {
        onMeetingCountdown: (cb) => {
          show = cb
          return offShow
        },
        onMeetingCountdownEnd: (cb) => {
          end = cb
          return offEnd
        }
      },
      set
    )
    return { show: (n: MeetingCountdownNotice) => show(n), end: (id: string) => end(id), set, stop, offShow, offEnd }
  }

  it('sets the countdown with the end time main sent, not one from its own clock', () => {
    const f = setup()
    f.show({ id: 'c1', subject: 'Sync', seconds: 5, endsAt: 4_321 })
    expect(f.set).toHaveBeenCalledWith({ id: 'c1', subject: 'Sync', endsAt: 4_321 })
  })

  it('clears it when main ends the same countdown, and ignores another id', () => {
    const f = setup()
    f.show({ id: 'c1', subject: null, seconds: 5, endsAt: 6_000 })
    f.set.mockClear()
    f.end('other')
    expect(f.set).not.toHaveBeenCalled()
    f.end('c1')
    expect(f.set).toHaveBeenCalledWith(null)
  })

  it('unsubscribes from both pushes', () => {
    const f = setup()
    f.stop()
    expect(f.offShow).toHaveBeenCalledTimes(1)
    expect(f.offEnd).toHaveBeenCalledTimes(1)
  })
})

describe('dropStaleCountdown', () => {
  const state = { id: 'c1', subject: 'Sync', endsAt: 10_000 }

  it('keeps a countdown through its end time and the whole confirmation window after it', () => {
    expect(dropStaleCountdown(state, 9_000)).toBe(state)
    expect(dropStaleCountdown(state, 10_000)).toBe(state)
    expect(dropStaleCountdown(state, 10_000 + MEETING_COUNTDOWN_STALE_MS)).toBe(state)
  })

  it('drops it once the window has passed, so a lost end push never leaves the bar forced open', () => {
    expect(dropStaleCountdown(state, 10_000 + MEETING_COUNTDOWN_STALE_MS + 1)).toBeNull()
  })

  it('has nothing to drop without a countdown', () => {
    expect(dropStaleCountdown(null, 99_000)).toBeNull()
  })
})

describe('watchCountdownHidden', () => {
  const makeDoc = (visibilityState: DocumentVisibilityState) => {
    const listeners = new Set<() => void>()
    const doc = {
      visibilityState,
      addEventListener: (_type: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void listeners.delete(fn)
    }
    return {
      doc,
      listeners,
      set: (state: DocumentVisibilityState) => {
        doc.visibilityState = state
        for (const fn of [...listeners]) fn()
      }
    }
  }

  it('reports each time the document turns hidden, and not when it turns visible', () => {
    const d = makeDoc('visible')
    const onHidden = vi.fn()
    watchCountdownHidden(d.doc as never, onHidden)
    expect(onHidden).not.toHaveBeenCalled()
    d.set('hidden')
    expect(onHidden).toHaveBeenCalledTimes(1)
    d.set('visible')
    expect(onHidden).toHaveBeenCalledTimes(1)
    d.set('hidden')
    expect(onHidden).toHaveBeenCalledTimes(2)
  })

  it('stops watching when asked', () => {
    const d = makeDoc('visible')
    const onHidden = vi.fn()
    const stop = watchCountdownHidden(d.doc as never, onHidden)
    stop()
    expect(d.listeners.size).toBe(0)
    d.set('hidden')
    expect(onHidden).not.toHaveBeenCalled()
  })
})

describe('ackOnceVisible', () => {
  /** A document whose visibility the test flips, with its visibilitychange listeners. */
  const makeDoc = (visibilityState: DocumentVisibilityState) => {
    const listeners = new Set<() => void>()
    const doc = {
      visibilityState,
      addEventListener: (_type: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void listeners.delete(fn)
    }
    return {
      doc,
      listeners,
      show: () => {
        doc.visibilityState = 'visible'
        for (const fn of [...listeners]) fn()
      }
    }
  }

  it('confirms at once when the overlay is visible', () => {
    const d = makeDoc('visible')
    const ack = vi.fn()
    ackOnceVisible(d.doc as never, ack)
    expect(ack).toHaveBeenCalledTimes(1)
  })

  it('waits while the overlay is hidden, then confirms once when it becomes visible', () => {
    const d = makeDoc('hidden')
    const ack = vi.fn()
    ackOnceVisible(d.doc as never, ack)
    expect(ack).not.toHaveBeenCalled()
    d.show()
    d.show()
    expect(ack).toHaveBeenCalledTimes(1)
    expect(d.listeners.size).toBe(0)
  })

  it('stops waiting when asked, and never confirms afterwards', () => {
    const d = makeDoc('hidden')
    const ack = vi.fn()
    const stop = ackOnceVisible(d.doc as never, ack)
    stop()
    expect(d.listeners.size).toBe(0)
    d.show()
    expect(ack).not.toHaveBeenCalled()
  })
})
