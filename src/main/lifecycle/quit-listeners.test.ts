import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { subscribeBeforeQuit, subscribeWillQuit, type BeforeQuitEvent } from './quit-listeners'

class App extends EventEmitter {}

describe('quit listener hub', () => {
  it(
    'keeps one will-quit listener no matter how many subscribers register, and emits no MaxListenersExceededWarning',
    async () => {
    const app = new App()
    app.setMaxListeners(10)
    const warnings: string[] = []
    const onWarning = (warning: Error): void => {
      warnings.push(warning.name)
    }
    process.on('warning', onWarning)
    const calls: number[] = []
    try {
      for (let i = 0; i < 25; i++) {
        const n = i
        subscribeWillQuit(app, () => {
          calls.push(n)
        })
      }
      expect(app.listenerCount('will-quit')).toBe(1)
      app.emit('will-quit')
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('warning', onWarning)
    }
    expect(calls).toHaveLength(25)
    expect(warnings).not.toContain('MaxListenersExceededWarning')
  })

  it('registers the same function once, removes it on unsubscribe, and does not call it after that', () => {
    const app = new App()
    let calls = 0
    const listener = (): void => {
      calls += 1
    }
    const unsubscribe = subscribeWillQuit(app, listener)
    subscribeWillQuit(app, listener)
    expect(app.listenerCount('will-quit')).toBe(1)
    app.emit('will-quit')
    expect(calls).toBe(1)
    unsubscribe()
    expect(app.listenerCount('will-quit')).toBe(0)
    app.emit('will-quit')
    expect(calls).toBe(1)
    subscribeWillQuit(app, listener)
    expect(app.listenerCount('will-quit')).toBe(1)
  })

  it('runs a once subscriber a single time and then removeListener drops the app hook', () => {
    const app = new App()
    let calls = 0
    subscribeWillQuit(
      app,
      () => {
        calls += 1
      },
      { once: true }
    )
    app.emit('will-quit')
    app.emit('will-quit')
    expect(calls).toBe(1)
    expect(app.listenerCount('will-quit')).toBe(0)
  })

  it('runs will-quit subscribers in registration order and still runs the earlier one when a later one throws', () => {
    const app = new App()
    const order: string[] = []
    subscribeWillQuit(app, () => order.push('first'))
    subscribeWillQuit(app, () => {
      order.push('boom')
      throw new Error('later listener failed')
    })
    subscribeWillQuit(app, () => order.push('skipped'))
    expect(() => app.emit('will-quit')).toThrow('later listener failed')
    expect(order).toEqual(['first', 'boom'])
  })

  it('forwards before-quit and lets an earlier subscriber prevent the default for a later one', () => {
    const app = new App()
    let prevented = false
    subscribeBeforeQuit(app, (event) => event.preventDefault())
    subscribeBeforeQuit(app, (event) => {
      prevented = event.defaultPrevented
    })
    const event: BeforeQuitEvent = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    app.emit('before-quit', event)
    expect(prevented).toBe(true)
    expect(app.listenerCount('before-quit')).toBe(1)
  })

  it('drops the before-quit app listener when the last subscriber leaves', () => {
    const app = new App()
    const unsubscribe = subscribeBeforeQuit(app, () => undefined)
    expect(app.listenerCount('before-quit')).toBe(1)
    unsubscribe()
    expect(app.listenerCount('before-quit')).toBe(0)
    app.emit('before-quit', {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    })
    expect(app.listenerCount('before-quit')).toBe(0)
  })

  it('does not call a subscriber that already unsubscribed', () => {
    const app = new App()
    const order: string[] = []
    let unsubscribeSecond: () => void = () => undefined
    subscribeWillQuit(app, () => {
      order.push('first')
      unsubscribeSecond()
    })
    unsubscribeSecond = subscribeWillQuit(app, () => order.push('second'))
    app.emit('will-quit')
    expect(order).toEqual(['first'])
    expect(app.listenerCount('will-quit')).toBe(1)
  })
})
