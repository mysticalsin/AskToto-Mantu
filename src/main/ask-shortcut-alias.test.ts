import { describe, expect, it, vi } from 'vitest'
import { isSafeAccelerator } from '@shared/accelerator'
import { ASK_FROM_COMMAND_ACCELERATOR, bindAskAlias } from './ask-shortcut-alias'
import { shortcutClaimKey } from './shortcut-claim-key'

function bind(
  over: {
    accel?: string
    claimed?: Map<string, string>
    register?: (accel: string, fn: () => void) => boolean
    claimKey?: (accel: string) => string
  } = {}
): {
  failures: { action: string; accel: string }[]
  warns: string[]
  registered: Array<[string, () => void]>
  claimed: Map<string, string>
  sendAsk: ReturnType<typeof vi.fn>
} {
  const failures: { action: string; accel: string }[] = []
  const warns: string[] = []
  const registered: Array<[string, () => void]> = []
  const claimed = over.claimed ?? new Map<string, string>()
  const sendAsk = vi.fn()
  bindAskAlias(
    {
      register:
        over.register ??
        ((accel, fn) => {
          registered.push([accel, fn])
          return true
        })
    },
    claimed,
    failures,
    sendAsk,
    { warn: (...args: unknown[]) => warns.push(args.map((part) => String(part)).join(' ')) },
    over.claimKey ?? ((accel) => accel),
    over.accel
  )
  return { failures, warns, registered, claimed, sendAsk }
}

describe('Ask alias for the retired command hotkey', () => {
  it('binds CommandOrControl+Shift+M to Ask and runs that callback', () => {
    expect(ASK_FROM_COMMAND_ACCELERATOR).toBe('CommandOrControl+Shift+M')
    expect(isSafeAccelerator(ASK_FROM_COMMAND_ACCELERATOR)).toBe(true)
    const bound = bind()
    expect(bound.registered).toHaveLength(1)
    expect(bound.registered[0][0]).toBe('CommandOrControl+Shift+M')
    expect(bound.failures).toEqual([])
    expect(bound.warns).toEqual([])
    expect(bound.claimed.get('CommandOrControl+Shift+M')).toBe('ask')
    bound.registered[0][1]()
    expect(bound.sendAsk).toHaveBeenCalledOnce()
  })

  it('does not register twice, and does not warn when Ask already owns the chord', () => {
    const claimed = new Map<string, string>([['CommandOrControl+Shift+M', 'ask']])
    const bound = bind({ claimed })
    expect(bound.registered).toEqual([])
    expect(bound.failures).toEqual([])
    expect(bound.warns).toEqual([])
    expect(claimed.get('CommandOrControl+Shift+M')).toBe('ask')
  })

  it('reports a duplicate when another action already owns the chord and does not replace it', () => {
    const claimed = new Map<string, string>([['CommandOrControl+Shift+M', 'hide']])
    const bound = bind({ claimed })
    expect(bound.registered).toEqual([])
    expect(bound.failures).toEqual([{ action: 'ask', accel: 'CommandOrControl+Shift+M' }])
    expect(bound.warns[0]).toContain('hide')
    expect(bound.warns[0]).not.toMatch(/transcript|meeting|password|secret/i)
    expect(claimed.get('CommandOrControl+Shift+M')).toBe('hide')
  })

  it('records a failure when the operating system refuses the chord', () => {
    const bound = bind({ register: () => false })
    expect(bound.registered).toEqual([])
    expect(bound.failures).toEqual([{ action: 'ask', accel: 'CommandOrControl+Shift+M' }])
    expect(bound.claimed.size).toBe(0)
  })

  it('records a failure when registration throws, and keeps the exception out of the message body', () => {
    const bound = bind({
      register: () => {
        throw new Error('private meeting note')
      }
    })
    expect(bound.failures).toEqual([{ action: 'ask', accel: 'CommandOrControl+Shift+M' }])
    expect(bound.warns.join('\n')).not.toContain('private meeting note')
    expect(bound.claimed.size).toBe(0)
  })

  it('refuses an empty, bare, or navigation accelerator and does not register it', () => {
    for (const accel of ['', '   ', 'M', 'Shift', 'Shift+Tab', 'Control+Tab']) {
      const bound = bind({ accel })
      expect(bound.registered, accel).toEqual([])
      expect(bound.failures, accel).toEqual([{ action: 'ask', accel }])
      expect(bound.claimed.size, accel).toBe(0)
    }
  })

  it('refuses a non-string accelerator without throwing', () => {
    const bound = bind({ accel: 12 as unknown as string })
    expect(bound.registered).toEqual([])
    expect(bound.failures).toEqual([{ action: 'ask', accel: '' }])
  })

  it('uses one claim key on Windows and macOS so a spelling alias cannot bind twice', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    const set = (platform: string): void => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    }
    try {
      set('win32')
      expect(shortcutClaimKey('CommandOrControl+Shift+M')).toBe('control+m+shift')
      expect(shortcutClaimKey('Ctrl+Shift+M')).toBe('control+m+shift')
      set('darwin')
      const mac = shortcutClaimKey('CommandOrControl+Shift+M')
      expect(mac).toBe(shortcutClaimKey('Cmd+Shift+M'))
      expect(mac).toBe(shortcutClaimKey('Command+Shift+M'))
      const claimed = new Map<string, string>([[mac, 'ask']])
      const bound = bind({ claimed, claimKey: shortcutClaimKey, accel: 'Cmd+Shift+M' })
      expect(bound.registered).toEqual([])
      expect(bound.failures).toEqual([])
    } finally {
      if (original) Object.defineProperty(process, 'platform', original)
    }
  })

  it('does not replace a Windows Control spelling of the same chord', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const taken = new Map<string, string>([['Ctrl+Shift+M', 'capture']])
      const blocked = bind({ claimed: taken, claimKey: shortcutClaimKey })
      expect(blocked.registered).toEqual([])
      expect(blocked.failures).toEqual([{ action: 'ask', accel: 'CommandOrControl+Shift+M' }])
      expect(blocked.warns[0]).toContain('capture')
      expect(blocked.warns[0]).not.toMatch(/transcript|meeting|password|secret/i)
      expect(taken.get('Ctrl+Shift+M')).toBe('capture')

      const owned = new Map<string, string>([['Control+Shift+M', 'ask']])
      const same = bind({ claimed: owned, claimKey: shortcutClaimKey })
      expect(same.registered).toEqual([])
      expect(same.failures).toEqual([])
      expect(same.warns).toEqual([])
      expect(owned.get('Control+Shift+M')).toBe('ask')
    } finally {
      if (original) Object.defineProperty(process, 'platform', original)
    }
  })
})
