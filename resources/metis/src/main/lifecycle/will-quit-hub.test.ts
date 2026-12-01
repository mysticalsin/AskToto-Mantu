import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

describe('will-quit hub', () => {
  let hooks: Array<() => void>
  let subscribeWillQuit: (listener: () => void) => void

  beforeEach(async () => {
    vi.resetModules()
    hooks = []
    const electron = await import('electron')
    vi.mocked(electron.app.on).mockImplementation(((event: string, listener: (...args: unknown[]) => void) => {
      if (event === 'will-quit') hooks.push(() => listener())
      return electron.app
    }) as typeof electron.app.on)
    ;({ subscribeWillQuit } = await import('./will-quit-hub'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('shares one app will-quit listener across subscribers', () => {
    const ran: string[] = []
    subscribeWillQuit(() => ran.push('a'))
    subscribeWillQuit(() => ran.push('b'))
    expect(hooks).toHaveLength(1)
    hooks[0]!()
    expect(ran).toEqual(['a', 'b'])
  })

  it('still runs later subscribers when an earlier one throws, and does not run them twice', () => {
    const good = vi.fn()
    subscribeWillQuit(() => {
      throw new Error('subscriber failed')
    })
    subscribeWillQuit(good)
    expect(() => hooks[0]!()).toThrow(/subscriber failed/)
    hooks[0]!()
    expect(good).toHaveBeenCalledOnce()
  })

  it('owner-session wiring registers its five teardowns through the hub', () => {
    const source = readFileSync(join(__dirname, 'owner-session-wiring.ts'), 'utf8')
    expect(source).not.toMatch(/app\.(on|once)\(\s*['"]will-quit['"]/)
    expect(source.match(/subscribeWillQuit\(/g)).toHaveLength(5)
  })
})
