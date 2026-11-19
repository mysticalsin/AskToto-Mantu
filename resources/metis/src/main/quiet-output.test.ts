import { afterEach, describe, expect, it, vi } from 'vitest'

type Handler = (...args: unknown[]) => void
type Made = {
  options: Record<string, unknown>
  handlers: Map<string, Handler>
  show: () => void
  close: () => void
}
const created: Made[] = []

vi.mock('electron', () => {
  class FakeNotification {
    static isSupported = (): boolean => true
    private readonly record: Made
    constructor(options: Record<string, unknown>) {
      this.record = { options, handlers: new Map(), show: vi.fn(), close: vi.fn() }
      created.push(this.record)
    }
    close(): void {
      this.record.close()
    }
    on(event: string, handler: Handler): this {
      this.record.handlers.set(event, handler)
      return this
    }
    show(): void {
      this.record.show()
    }
  }
  return { Notification: FakeNotification }
})

vi.mock('./infra/scheduler/quiet-monitor', () => ({ startQuietMonitor: () => () => {} }))

import { configureQuietOutput, isScreenSharing, showQuietNotification } from './quiet-output'

const realPlatform = process.platform
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value })
}

afterEach(() => {
  setPlatform(realPlatform)
  created.length = 0
})

describe('showQuietNotification actions', () => {
  it('passes action buttons on macOS and runs onAction with the pressed index', () => {
    setPlatform('darwin')
    const onAction = vi.fn()
    showQuietNotification({
      title: 'Métis started recording',
      body: 'Sync',
      directRequest: true,
      actions: [{ text: 'Stop' }],
      onAction
    })
    const n = created[0]
    expect(n?.options.actions).toEqual([{ type: 'button', text: 'Stop' }])
    expect(n?.show).toHaveBeenCalledTimes(1)
    n?.handlers.get('action')?.({}, 0)
    expect(onAction).toHaveBeenCalledWith(0)
  })

  it('passes action buttons on Windows too', () => {
    setPlatform('win32')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true, actions: [{ text: 'Stop' }] })
    expect(created[0]?.options.actions).toEqual([{ type: 'button', text: 'Stop' }])
  })

  it('leaves the actions key out on other platforms', () => {
    setPlatform('linux')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true, actions: [{ text: 'Stop' }] })
    expect(created[0]?.options).not.toHaveProperty('actions')
  })

  it('hands the created notification to onCreated, so the caller can close it', () => {
    const onCreated = vi.fn()
    showQuietNotification({ title: 'T', body: 'B', directRequest: true, onCreated })
    expect(onCreated).toHaveBeenCalledTimes(1)
    onCreated.mock.calls[0]?.[0].close()
    expect(created[0]?.close).toHaveBeenCalledTimes(1)
  })

  it('keeps a plain notification free of actions', () => {
    setPlatform('darwin')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true })
    expect(created[0]?.options).not.toHaveProperty('actions')
  })
})

describe('isScreenSharing', () => {
  afterEach(() => configureQuietOutput({}))

  it('is true while the share signal reads sharing or unreadable, false when readable and idle or absent', () => {
    configureQuietOutput({ readScreenShare: () => ({ available: true, state: 'sharing' }) })
    expect(isScreenSharing()).toBe(true)
    configureQuietOutput({ readScreenShare: () => ({ available: true, state: 'unknown' }) })
    expect(isScreenSharing()).toBe(true)
    configureQuietOutput({ readScreenShare: () => ({ available: true, state: 'not-sharing' }) })
    expect(isScreenSharing()).toBe(false)
    configureQuietOutput({ readScreenShare: () => ({ available: false, state: 'unknown' }) })
    expect(isScreenSharing()).toBe(false)
  })
})
