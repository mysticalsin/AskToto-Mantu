import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import { meetingAlertNotifier } from './meeting-alert-click'

function event(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject: 'Sync',
    start: new Date(1_700_000_000_000).toISOString(),
    allDay: false,
    online: false,
    attendees: 2,
    ...over
  } as CalendarEvent
}

function harness(openExternal: (url: string) => Promise<void> = async () => {}, show?: () => unknown) {
  const shown: Array<{ title: string; body: string; onClick: () => void }> = []
  const reveal = vi.fn()
  const open = vi.fn(openExternal)
  const notify = meetingAlertNotifier({
    show: show ?? ((o) => shown.push(o)),
    openExternal: open,
    reveal
  })
  return { notify, shown, open, reveal }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('meetingAlertNotifier', () => {
  it('uses a neutral title and carries the body: the meeting subject never reaches the notification', () => {
    const h = harness()
    h.notify(event(), 'Starts in 1 minute')
    expect(h.shown).toHaveLength(1)
    expect(h.shown[0]).toMatchObject({ title: 'Meeting starting soon', body: 'Starts in 1 minute' })
    expect(JSON.stringify(h.shown[0])).not.toContain('Sync')
  })

  it('opens the join link on click and does not reveal', async () => {
    const h = harness()
    h.notify(event({ joinUrl: 'https://teams.example/j' }), 'Starts in 1 minute')
    h.shown[0]?.onClick()
    await settle()
    expect(h.open).toHaveBeenCalledWith('https://teams.example/j')
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('reveals once when the link fails to open', async () => {
    const h = harness(() => Promise.reject(new Error('no handler')))
    h.notify(event({ joinUrl: 'https://teams.example/j' }), 'Starts in 1 minute')
    h.shown[0]?.onClick()
    await settle()
    expect(h.reveal).toHaveBeenCalledTimes(1)
  })

  it('reveals once when there is no join link', async () => {
    const h = harness()
    h.notify(event(), 'Starts in 1 minute')
    h.shown[0]?.onClick()
    await settle()
    expect(h.reveal).toHaveBeenCalledTimes(1)
    expect(h.open).not.toHaveBeenCalled()
  })

  it('never passes a link that is not https to the OS', async () => {
    const h = harness()
    h.notify(event({ joinUrl: 'file:///x' }), 'Starts in 1 minute')
    h.shown[0]?.onClick()
    await settle()
    expect(h.open).not.toHaveBeenCalled()
    expect(h.reveal).toHaveBeenCalledTimes(1)
  })

  it('never passes a mailto link to the OS', async () => {
    const h = harness()
    h.notify(event({ joinUrl: 'mailto:someone@example.com?subject=hi' }), 'Starts in 1 minute')
    h.shown[0]?.onClick()
    await settle()
    expect(h.open).not.toHaveBeenCalled()
    expect(h.reveal).toHaveBeenCalledTimes(1)
  })

  it('swallows a notification that cannot be shown', () => {
    const h = harness(undefined, () => {
      throw new Error('blocked')
    })
    expect(() => h.notify(event(), 'Starts in 1 minute')).not.toThrow()
  })
})
