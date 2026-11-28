import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { OPEN_PATH_UNANSWERED, OPEN_PATH_WAIT_MS } from './open-path-deadline'
import { openLinuxPath, type LinuxPathChild } from './open-linux-path'

class FakeChild extends EventEmitter implements LinuxPathChild {
  killed = false
  on(event: 'exit', listener: (code: number | null) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  on(event: string, listener: (...args: never[]) => void): this {
    return super.on(event, listener)
  }
  kill(): void {
    this.killed = true
  }
}

describe('openLinuxPath', () => {
  it('says the folder opened when xdg-open exits, without waiting for the folder app', async () => {
    const child = new FakeChild()
    const pending = openLinuxPath('/meetings', () => child)
    child.emit('exit', 0)
    await expect(pending).resolves.toBe('')
  })

  it('says it could not be opened when xdg-open fails or never exits', async () => {
    const failed = new FakeChild()
    const failure = openLinuxPath('/meetings', () => failed)
    failed.emit('exit', 1)
    await expect(failure).resolves.toBe(OPEN_PATH_UNANSWERED)

    vi.useFakeTimers()
    const hung = new FakeChild()
    const pending = openLinuxPath('/meetings', () => hung)
    await vi.advanceTimersByTimeAsync(OPEN_PATH_WAIT_MS)
    await expect(pending).resolves.toBe(OPEN_PATH_UNANSWERED)
    expect(hung.killed).toBe(true)
    vi.useRealTimers()
  })
})
