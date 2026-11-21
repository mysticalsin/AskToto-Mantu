import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  class Notification {
    static isSupported(): boolean {
      return true
    }
    on(): void {}
    show(): void {}
  }
  return { Notification }
})

const { configureQuietOutput, showQuietNotification } = await import('./quiet-output')

describe('updater and system notices', () => {
  afterEach(() => {
    configureQuietOutput({})
  })

  it('shows an updater notice while quiet mode would defer every toast', () => {
    configureQuietOutput({
      getQuietMode: () => 'always',
      isInCall: () => true,
      monitorIntervalMs: 60_000
    })
    const notice = Object.assign(
      { title: 'Update ready to install', body: 'ready' },
      { systemNotice: true }
    )
    expect(showQuietNotification(notice)).toBe('allow')
  })
})
