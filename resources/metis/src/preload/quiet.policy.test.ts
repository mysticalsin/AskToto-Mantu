import { describe, expect, it, vi } from 'vitest'
import type { IpcRenderer } from 'electron'
import type { QuietPolicy } from '../shared/quiet-mode-settings'
import { QUIET_IPC } from '../shared/quiet-ipc'
import { createQuietPreloadApi } from './quiet'

const ALLOW: QuietPolicy = {
  toast: 'allow',
  sound: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}

describe('quiet policy changed subscription', () => {
  it('subscribes to the one policy channel and removes that listener on unsubscribe', () => {
    const listeners = new Map<string, Array<(event: unknown, payload: unknown) => void>>()
    const ipc = {
      invoke: vi.fn(),
      on: (channel: string, handler: (event: unknown, payload: unknown) => void) => {
        const list = listeners.get(channel) ?? []
        list.push(handler)
        listeners.set(channel, list)
      },
      removeListener: (channel: string, handler: (event: unknown, payload: unknown) => void) => {
        const list = listeners.get(channel) ?? []
        listeners.set(
          channel,
          list.filter((item) => item !== handler)
        )
      }
    }
    const api = createQuietPreloadApi(ipc as unknown as Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>)
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = api.onQuietPolicyChanged(first)
    const offSecond = api.onQuietPolicyChanged(second)
    expect(listeners.get(QUIET_IPC.policyChanged)).toHaveLength(2)
    listeners.get(QUIET_IPC.policyChanged)?.[0]?.({}, ALLOW)
    expect(first).toHaveBeenCalledWith(ALLOW)
    expect(second).not.toHaveBeenCalled()
    offFirst()
    expect(listeners.get(QUIET_IPC.policyChanged)).toHaveLength(1)
    offSecond()
    expect(listeners.get(QUIET_IPC.policyChanged)).toEqual([])
    expect(listeners.get(QUIET_IPC.outputReleased) ?? []).toEqual([])
  })
})
