import { afterEach, describe, expect, it, vi } from 'vitest'

type Handler = (...args: unknown[]) => void
type Made = { options: Record<string, unknown>; handlers: Map<string, Handler>; show: () => void }
const created: Made[] = []

vi.mock('electron', () => {
  class FakeNotification {
    static isSupported = (): boolean => true
    private readonly record: Made
    constructor(options: Record<string, unknown>) {
      this.record = { options, handlers: new Map(), show: vi.fn() }
      created.push(this.record)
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

import { showQuietNotification } from './quiet-output'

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

  it('leaves the actions key out on other platforms', () => {
    setPlatform('win32')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true, actions: [{ text: 'Stop' }] })
    expect(created[0]?.options).not.toHaveProperty('actions')
  })

  it('keeps a plain notification free of actions', () => {
    setPlatform('darwin')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true })
    expect(created[0]?.options).not.toHaveProperty('actions')
  })

  it('omits the actions key when the button list is empty', () => {
    setPlatform('darwin')
    showQuietNotification({ title: 'T', body: 'B', directRequest: true, actions: [] })
    expect(created[0]?.options).not.toHaveProperty('actions')
  })
})
