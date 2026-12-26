import { describe, expect, it, vi } from 'vitest'
import type { Browser, LaunchOptions } from 'playwright'
import { closeChromium, launchChromium, missingChromiumExecutable } from './launch-chromium'

function fakeBrowser(): Browser {
  return { close: vi.fn() } as unknown as Browser
}

function missing(): Error {
  return new Error("browserType.launch: Executable doesn't exist at /cache/chromium-headless-shell")
}

describe('launchChromium', () => {
  it('uses the pinned browser when that build is installed', async () => {
    const browser = fakeBrowser()
    const launch = vi.fn(async () => browser)
    await expect(launchChromium({ headless: true }, launch, [])).resolves.toBe(browser)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch.mock.calls[0]?.[0]).toMatchObject({ headless: true })
    expect(launch.mock.calls[0]?.[0]?.channel).toBeUndefined()
  })

  it('falls back to Chrome only after the pinned executable is missing', async () => {
    const browser = fakeBrowser()
    const launch = vi.fn(async (options?: LaunchOptions) => {
      if (options?.channel !== 'chrome') throw missing()
      return browser
    })
    await expect(launchChromium({}, launch, ['chrome'])).resolves.toBe(browser)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(launch.mock.calls[1]?.[0]).toMatchObject({ headless: true, channel: 'chrome' })
  })

  it('tries Edge after Chrome on a Windows channel list', async () => {
    const browser = fakeBrowser()
    const launch = vi.fn(async (options?: LaunchOptions) => {
      if (options?.channel !== 'msedge') throw missing()
      return browser
    })
    await expect(launchChromium({}, launch, ['chrome', 'msedge'])).resolves.toBe(browser)
    expect(launch.mock.calls.map((call) => call[0]?.channel)).toEqual([undefined, 'chrome', 'msedge'])
  })

  it('does not hide a launch failure that is not a missing browser', async () => {
    const launch = vi.fn(async () => {
      throw new Error('browser closed unexpectedly')
    })
    await expect(launchChromium({}, launch, ['chrome'])).rejects.toThrow('browser closed unexpectedly')
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('does not swap channel when the caller already chose one', async () => {
    const launch = vi.fn(async () => {
      throw missing()
    })
    await expect(launchChromium({ channel: 'chrome' }, launch, ['msedge'])).rejects.toThrow("Executable doesn't exist")
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('reports both failures when every channel is missing too', async () => {
    const launch = vi.fn(async () => {
      throw missing()
    })
    await expect(launchChromium({}, launch, ['chrome'])).rejects.toThrow(/Browser channel fallback failed/)
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it('rethrows a non-Error that is not the missing-executable text', async () => {
    expect(missingChromiumExecutable(missing())).toBe(true)
    expect(missingChromiumExecutable(new Error('timeout'))).toBe(false)
    expect(missingChromiumExecutable(undefined)).toBe(false)
    expect(missingChromiumExecutable('')).toBe(false)
    const launch = vi.fn(async () => {
      throw 'not an executable gap'
    })
    await expect(launchChromium({}, launch, ['chrome'])).rejects.toBe('not an executable gap')
  })

  it('closes a browser that exits, and kills one whose close never finishes', async () => {
    let killed = false
    const quick = {
      close: async () => undefined,
      process: () => ({
        kill: () => {
          killed = true
        }
      })
    } as unknown as Browser
    await closeChromium(quick, 1_000)
    expect(killed).toBe(false)

    let forced = false
    const stuck = {
      close: () => new Promise(() => undefined),
      process: () => ({
        kill: () => {
          forced = true
        }
      })
    } as unknown as Browser
    await closeChromium(stuck, 20)
    expect(forced).toBe(true)
    await expect(closeChromium(undefined, 20)).resolves.toBeUndefined()
  })

  it('reports a close error and ignores one that arrives after the kill', async () => {
    const refused = {
      close: async () => {
        throw new Error('close refused')
      },
      process: () => ({ kill: () => undefined })
    } as unknown as Browser
    await expect(closeChromium(refused, 1_000)).rejects.toThrow('close refused')

    let rejectLate: (error: Error) => void = () => undefined
    const hung = {
      close: () =>
        new Promise<void>((_resolve, reject) => {
          rejectLate = reject
        }),
      process: () => ({ kill: () => undefined })
    } as unknown as Browser
    await closeChromium(hung, 20)
    rejectLate(new Error('late close'))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

  it('stops on the first channel error that is not a missing executable', async () => {
    const launch = vi.fn(async (options?: LaunchOptions) => {
      if (!options?.channel) throw missing()
      throw new Error('display unavailable')
    })
    await expect(launchChromium({}, launch, ['chrome', 'msedge'])).rejects.toThrow('display unavailable')
    expect(launch).toHaveBeenCalledTimes(2)
  })
})
