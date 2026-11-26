import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AppleCalendarStatus } from '@shared/apple-calendar'
import {
  AppleCalendarAddView,
  buildAppleEvent,
  watchAppleCalendarStatus,
  type AppleCalendarAddViewProps
} from './AppleCalendarAdd'

function view(status: AppleCalendarStatus, over: Partial<AppleCalendarAddViewProps> = {}): string {
  return renderToStaticMarkup(
    <AppleCalendarAddView
      status={status}
      startLocal="2026-10-25T10:00"
      durationMinutes={30}
      busy={false}
      message={null}
      onStartChange={vi.fn()}
      onDurationChange={vi.fn()}
      onAllowAccess={vi.fn()}
      onAdd={vi.fn()}
      {...over}
    />
  )
}

describe('AppleCalendarAdd (G65c)', () => {
  it('renders nothing when EventKit is not available on this Mac', () => {
    expect(view({ available: false })).toBe('')
    expect(view({ available: true })).toBe('')
  })

  it('offers Add with the no-invitations line when access is full', () => {
    const html = view({ available: true, permission: 'fullAccess' })
    expect(html).toContain('Add to Apple Calendar')
    expect(html).toContain('No invitations are sent.')
    expect(html).not.toContain('Allow Calendar access')
  })

  it('offers an explicit Allow button, and never prompts by itself, while the system has not asked', () => {
    const html = view({ available: true, permission: 'notDetermined' })
    expect(html).toContain('Allow Calendar access')
  })

  it.each([
    'denied',
    'restricted',
    'writeOnly'
  ] as const)('%s shows the typed permission copy and disables Add', (p) => {
    const html = view({ available: true, permission: p })
    expect(html).toContain('System Settings')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Add to Apple Calendar/)
    expect(html).not.toContain('Allow Calendar access')
  })

  it('builds UTC ISO times from the local start and refuses an empty or invalid start', () => {
    const e = buildAppleEvent(' Follow-up: Sync ', '2026-10-25T10:00', 30)
    expect(e?.subject).toBe('Follow-up: Sync')
    expect(Date.parse(e?.endIso ?? '') - Date.parse(e?.startIso ?? '')).toBe(30 * 60_000)
    expect(buildAppleEvent('x', '', 30)).toBeNull()
    expect(buildAppleEvent('x', 'not a date', 30)).toBeNull()
  })
})

type Listener = () => void

function fakeFront(): {
  win: { addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }
  doc: {
    visibilityState: DocumentVisibilityState
    addEventListener: ReturnType<typeof vi.fn>
    removeEventListener: ReturnType<typeof vi.fn>
  }
  windowListeners: Map<string, Listener>
  documentListeners: Map<string, Listener>
} {
  const windowListeners = new Map<string, Listener>()
  const documentListeners = new Map<string, Listener>()
  const win = {
    addEventListener: vi.fn((type: string, fn: Listener) => windowListeners.set(type, fn)),
    removeEventListener: vi.fn((type: string, fn: Listener) => {
      if (windowListeners.get(type) === fn) windowListeners.delete(type)
    })
  }
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: vi.fn((type: string, fn: Listener) => documentListeners.set(type, fn)),
    removeEventListener: vi.fn((type: string, fn: Listener) => {
      if (documentListeners.get(type) === fn) documentListeners.delete(type)
    })
  }
  return { win, doc, windowListeners, documentListeners }
}

describe('watchAppleCalendarStatus', () => {
  it('reads once now and again each time the app comes back to the front, not while it is hidden', () => {
    const refresh = vi.fn()
    const { win, doc, windowListeners, documentListeners } = fakeFront()
    const stop = watchAppleCalendarStatus(refresh, { window: win, document: doc })
    expect(refresh).toHaveBeenCalledTimes(1)

    windowListeners.get('focus')?.()
    expect(refresh).toHaveBeenCalledTimes(2)

    documentListeners.get('visibilitychange')?.()
    expect(refresh).toHaveBeenCalledTimes(3)

    doc.visibilityState = 'hidden'
    documentListeners.get('visibilitychange')?.()
    expect(refresh).toHaveBeenCalledTimes(3)

    stop()
    doc.visibilityState = 'visible'
    windowListeners.get('focus')?.()
    documentListeners.get('visibilitychange')?.()
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('removes exactly the listeners it added', () => {
    const { win, doc, windowListeners, documentListeners } = fakeFront()
    const stop = watchAppleCalendarStatus(vi.fn(), { window: win, document: doc })
    expect(win.addEventListener).toHaveBeenCalledWith('focus', expect.any(Function))
    expect(doc.addEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    stop()
    expect(windowListeners.size).toBe(0)
    expect(documentListeners.size).toBe(0)
    expect(win.removeEventListener).toHaveBeenCalledTimes(1)
    expect(doc.removeEventListener).toHaveBeenCalledTimes(1)
  })
})
