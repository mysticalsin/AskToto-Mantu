import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { MeetingCountdownNotice } from '@shared/meeting-countdown'
import { followMeetingCountdown, MeetingCountdownToast } from './MeetingCountdownToast'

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
      set,
      () => 1_000
    )
    return { show: (n: MeetingCountdownNotice) => show(n), end: (id: string) => end(id), set, stop, offShow, offEnd }
  }

  it('sets the countdown with its end time when main shows one', () => {
    const f = setup()
    f.show({ id: 'c1', subject: 'Sync', seconds: 5 })
    expect(f.set).toHaveBeenCalledWith({ id: 'c1', subject: 'Sync', endsAt: 6_000 })
  })

  it('clears it when main ends the same countdown, and ignores another id', () => {
    const f = setup()
    f.show({ id: 'c1', subject: null, seconds: 5 })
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
