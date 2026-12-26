import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuietPolicy } from '@shared/quiet-mode-settings'
import { QUIET_IPC } from '@shared/quiet-ipc'
import { readModuleSource } from '../test-helpers/module-source'

vi.mock('electron', () => ({
  Notification: class Notification {
    static isSupported(): boolean {
      return false
    }
    on(): void {}
    show(): void {}
  }
}))

import { configureQuietOutput, submitQuietOutput } from './quiet-output'

const ALLOW: QuietPolicy = {
  toast: 'allow',
  sound: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}
const SHARING_QUIET: QuietPolicy = {
  toast: 'defer',
  sound: 'drop',
  proactiveSuggestion: 'defer',
  autoAnswerCard: 'defer',
  coachCue: 'defer'
}

type Share = { available: boolean; state: 'sharing' | 'not-sharing' | 'unknown' }
const notSharing: Share = { available: true, state: 'not-sharing' }
const sharing: Share = { available: true, state: 'sharing' }
const focusClear = { voice: 'inactive' as const, text: 'inactive' as const }
const INTERVAL = 200

afterEach(() => {
  configureQuietOutput({})
  vi.useRealTimers()
})

function arm(input: {
  share?: typeof notSharing | typeof sharing
  inCall?: boolean
  mode?: 'off' | 'calls-and-screen-sharing' | 'always'
  focus?: { voice: 'active' | 'inactive' | 'unknown'; text: 'active' | 'inactive' | 'unknown' }
  shareRead?: () => { available: boolean; state: 'sharing' | 'not-sharing' | 'unknown' }
  onQuietPolicyChanged: (policy: QuietPolicy) => void
}): void {
  configureQuietOutput({
    getQuietMode: () => input.mode ?? 'calls-and-screen-sharing',
    isInCall: () => input.inCall ?? false,
    readScreenShare: input.shareRead ?? (() => input.share ?? notSharing),
    readFocus: () => input.focus ?? focusClear,
    onQuietPolicyChanged: input.onQuietPolicyChanged,
    monitorIntervalMs: INTERVAL
  })
}

describe('the quiet monitor pushes a policy change without a settings event', () => {
  it('a share that starts after startup emits defer, and a later tick with the same share does not', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({ shareRead: () => share, onQuietPolicyChanged: (policy) => seen.push(policy) })
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([])
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([expect.objectContaining({ toast: 'defer' })])
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toHaveLength(1)
  })

  it('a share that ends after startup emits allow', () => {
    vi.useFakeTimers()
    let share: Share = sharing
    const seen: QuietPolicy[] = []
    arm({ shareRead: () => share, onQuietPolicyChanged: (policy) => seen.push(policy) })
    share = notSharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([expect.objectContaining({ toast: 'allow' })])
  })

  it('an OS text Focus change emits, and a meeting phase change emits, with no settings callback', () => {
    vi.useFakeTimers()
    let text: 'active' | 'inactive' = 'inactive'
    let inCall = false
    const seen: QuietPolicy[] = []
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => inCall,
      readScreenShare: () => notSharing,
      readFocus: () => ({ voice: 'inactive', text }),
      onQuietPolicyChanged: (policy) => seen.push(policy),
      monitorIntervalMs: INTERVAL
    })
    text = 'active'
    vi.advanceTimersByTime(INTERVAL)
    expect(seen.map((policy) => policy.toast)).toEqual(['defer'])
    text = 'inactive'
    inCall = true
    vi.advanceTimersByTime(INTERVAL)
    expect(seen.map((policy) => policy.toast)).toEqual(['defer', 'defer'])
    expect(seen[1]?.sound).toBe('drop')
  })

  it('a quiet-mode settings change is seen on the next tick', () => {
    vi.useFakeTimers()
    let mode: 'calls-and-screen-sharing' | 'always' = 'calls-and-screen-sharing'
    const seen: QuietPolicy[] = []
    configureQuietOutput({
      getQuietMode: () => mode,
      isInCall: () => false,
      readScreenShare: () => notSharing,
      readFocus: () => focusClear,
      onQuietPolicyChanged: (policy) => seen.push(policy),
      monitorIntervalMs: INTERVAL
    })
    mode = 'always'
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([expect.objectContaining({ toast: 'defer', sound: 'drop' })])
  })

  it('a thrown share read does not stop the next change from being pushed', () => {
    vi.useFakeTimers()
    let boom = false
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => {
        if (boom) throw new Error('share unreadable')
        return share
      },
      onQuietPolicyChanged: (policy) => seen.push(policy)
    })
    boom = true
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    boom = false
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen.map((policy) => policy.toast)).toEqual(['defer'])
  })

  it('configuring again replaces the monitor instead of registering a second one', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    const push = (policy: QuietPolicy): void => {
      seen.push(policy)
    }
    arm({ shareRead: () => share, onQuietPolicyChanged: push })
    arm({ shareRead: () => share, onQuietPolicyChanged: push })
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toHaveLength(1)
  })

  it('an unknown share after a clear reading pushes the same defer as a reported share', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({ shareRead: () => share, onQuietPolicyChanged: (policy) => seen.push(policy) })
    share = { available: true, state: 'unknown' }
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([SHARING_QUIET])
  })

  it('quiet mode off still pushes a reported share and leaves the toast allowed', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({
      mode: 'off',
      shareRead: () => share,
      onQuietPolicyChanged: (policy) => seen.push(policy)
    })
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([
      expect.objectContaining({ toast: 'allow', sound: 'allow', coachCue: 'defer' })
    ])
  })

  it('a throwing release still pushes the policy that ended the share', () => {
    vi.useFakeTimers()
    let share: Share = sharing
    const seen: QuietPolicy[] = []
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => false,
      readScreenShare: () => share,
      readFocus: () => focusClear,
      onQuietReleased: () => {
        throw new Error('release failed')
      },
      onQuietPolicyChanged: (policy) => seen.push(policy),
      monitorIntervalMs: INTERVAL
    })
    vi.advanceTimersByTime(INTERVAL)
    submitQuietOutput('toast', false, () => {})
    share = notSharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    expect(seen.map((policy) => policy.toast)).toEqual(['allow'])
  })

  it('a malformed share sample does not stop the next change from being pushed', () => {
    vi.useFakeTimers()
    let bad = false
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => {
        if (!bad) return share
        return {
          available: true,
          get state(): 'sharing' {
            throw new Error('bad share')
          }
        }
      },
      onQuietPolicyChanged: (policy) => seen.push(policy)
    })
    bad = true
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    bad = false
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen.map((policy) => policy.toast)).toEqual(['defer'])
  })

  it('an empty or malformed policy is not what the monitor emits', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({ shareRead: () => share, onQuietPolicyChanged: (policy) => seen.push(policy) })
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen[0]).toEqual(SHARING_QUIET)
  })

  it('a throwing policy callback does not escape the tick, and the next tick retries that share once', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    let fail = true
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => share,
      onQuietPolicyChanged: (policy) => {
        if (fail) throw new Error('send failed')
        seen.push(policy)
      }
    })
    share = sharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    expect(seen).toEqual([])
    fail = false
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([SHARING_QUIET])
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toHaveLength(1)
  })

  it('a non-Error throw from the policy callback is swallowed and the same share is pushed once', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    let fail = true
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => share,
      onQuietPolicyChanged: (policy) => {
        if (fail) throw 'send failed'
        seen.push(policy)
      }
    })
    share = sharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    fail = false
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([SHARING_QUIET])
  })

  it('a share that starts and ends during a failed push does not emit the missed defer', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => share,
      onQuietPolicyChanged: () => {
        throw new Error('send failed')
      }
    })
    share = sharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    share = notSharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    expect(seen).toEqual([])
  })

  it('a later change is retried on its own when that push throws', () => {
    vi.useFakeTimers()
    let share: Share = notSharing
    let fail = false
    const seen: QuietPolicy[] = []
    arm({
      shareRead: () => share,
      onQuietPolicyChanged: (policy) => {
        if (fail) throw new Error('send failed')
        seen.push(policy)
      }
    })
    share = sharing
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([SHARING_QUIET])
    fail = true
    share = notSharing
    expect(() => vi.advanceTimersByTime(INTERVAL)).not.toThrow()
    expect(seen).toEqual([SHARING_QUIET])
    fail = false
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toEqual([SHARING_QUIET, ALLOW])
    vi.advanceTimersByTime(INTERVAL)
    expect(seen).toHaveLength(2)
  })
})

describe('quiet policy push sender', () => {
  it('sends only a live main window a known quiet channel, and refuses a bad policy', async () => {
    const mod = await import('./ipc/settings-system-ipc')
    expect(typeof mod.sendToLiveMain).toBe('function')
    const send = vi.fn()
    const live = { isDestroyed: () => false, webContents: { id: 4, send } }
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, ALLOW)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(QUIET_IPC.policyChanged, ALLOW)
    const dead = { isDestroyed: () => true, webContents: { id: 4, send } }
    expect(mod.sendToLiveMain(dead, QUIET_IPC.policyChanged, ALLOW)).toBe(false)
    expect(
      mod.sendToLiveMain(
        {
          isDestroyed: () => false,
          get webContents(): { id: number; send: typeof send } {
            throw new Error('gone')
          }
        },
        QUIET_IPC.policyChanged,
        ALLOW
      )
    ).toBe(false)
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, { toast: 'nope' })).toBe(false)
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, null)).toBe(false)
    expect(mod.sendToLiveMain(live, 'quiet:policy:evil', ALLOW)).toBe(false)
    expect(mod.sendToLiveMain({ ...live, webContents: { id: -1, send } }, QUIET_IPC.policyChanged, ALLOW)).toBe(false)
    expect(mod.sendToLiveMain(null, QUIET_IPC.policyChanged, ALLOW)).toBe(false)
    expect(
      mod.sendToLiveMain({ ...live, webContents: { id: 1.5, send } }, QUIET_IPC.policyChanged, ALLOW)
    ).toBe(false)
    expect(
      mod.sendToLiveMain(
        { ...live, webContents: { id: 4, isDestroyed: () => true, send } },
        QUIET_IPC.policyChanged,
        ALLOW
      )
    ).toBe(false)
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, { ...ALLOW, coachCue: 'nope' })).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    expect(mod.sendToLiveMain(live, QUIET_IPC.outputReleased, { channels: [] })).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
  }, 90_000)

  it('a throwing webContents.send returns false and does not throw', async () => {
    const mod = await import('./ipc/settings-system-ipc')
    const send = vi.fn()
    const live = { isDestroyed: () => false, webContents: { id: 4, send } }
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, ALLOW)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const boom = vi.fn(() => {
      throw new Error('frame disposed')
    })
    const broken = { isDestroyed: () => false, webContents: { id: 9, send: boom } }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(mod.sendToLiveMain(broken, QUIET_IPC.policyChanged, ALLOW)).toBe(false)
      expect(mod.sendToLiveMain(broken, QUIET_IPC.policyChanged, SHARING_QUIET)).toBe(false)
      const odd = vi.fn(() => {
        throw 'frame disposed'
      })
      expect(
        mod.sendToLiveMain(
          { isDestroyed: () => false, webContents: { id: 3, send: odd } },
          QUIET_IPC.outputReleased,
          { channels: [] }
        )
      ).toBe(false)
      expect(odd).toHaveBeenCalledTimes(1)
      expect(log).not.toHaveBeenCalled()
      expect(info).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
      const dumped = [log, info, warn, error].flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n')
      expect(dumped).not.toContain('defer')
      expect(dumped).not.toContain('frame disposed')
    } finally {
      log.mockRestore()
      info.mockRestore()
      warn.mockRestore()
      error.mockRestore()
    }
    expect(send).toHaveBeenCalledTimes(1)
    expect(boom).toHaveBeenCalledTimes(2)
    expect(mod.sendToLiveMain(live, QUIET_IPC.policyChanged, SHARING_QUIET)).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(QUIET_IPC.policyChanged, SHARING_QUIET)
  }, 90_000)

  it('index registers the push once, on the validated sender, and does not handle the channel', () => {
    const index = readModuleSource('src/main', './index').text
    const settings = readModuleSource('src/main/ipc', './settings-system-ipc').text
    const hits = index.match(/onQuietPolicyChanged/g) ?? []
    expect(hits).toEqual(['onQuietPolicyChanged'])
    expect(index).toContain('sendToLiveMain(win, QUIET_IPC.policyChanged, policy)')
    expect(index).toContain("throw new Error('quiet policy was not delivered')")
    expect(settings).not.toMatch(/ipcMain\.handle\(\s*QUIET_IPC\.policyChanged/)
    expect(settings.match(/function sendToLiveMain/g)).toEqual(['function sendToLiveMain'])
  })
})
