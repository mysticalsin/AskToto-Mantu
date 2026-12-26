import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useOrgCoachingOff } from './use-org-coaching'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

let latest: boolean
const Harness = (): null => {
  latest = useOrgCoachingOff()
  return null
}

let orgCoachingOff: ReturnType<typeof vi.fn>
let mounted: Mounted<Record<string, never>> | null

async function start(): Promise<void> {
  mounted = mountComponent(Harness, {})
  await mounted.settle()
}

beforeEach(() => {
  orgCoachingOff = vi.fn(async () => true)
  vi.stubGlobal('window', { toto: { liveCoach: { orgCoachingOff } } })
  mounted = null
})
afterEach(() => {
  mounted?.unmount()
  vi.unstubAllGlobals()
})

describe('useOrgCoachingOff', () => {
  it('starts false so the coach is not hidden before the answer arrives', () => {
    mounted = mountComponent(Harness, {})
    expect(latest).toBe(false)
  })

  it('is true when the organisation turned coaching off', async () => {
    await start()
    expect(orgCoachingOff).toHaveBeenCalledTimes(1)
    expect(latest).toBe(true)
  })

  it('is false when the organisation allows coaching', async () => {
    orgCoachingOff.mockResolvedValue(false)
    await start()
    expect(orgCoachingOff).toHaveBeenCalledTimes(1)
    expect(latest).toBe(false)
  })

  it('stays false when the answer cannot be read, so the coach stays available', async () => {
    orgCoachingOff.mockRejectedValue(new Error('no bridge'))
    await start()
    expect(orgCoachingOff).toHaveBeenCalledTimes(1)
    expect(latest).toBe(false)
  })

  it('stops listening for the answer once the window is gone', async () => {
    let answer: (value: boolean) => void = () => {}
    orgCoachingOff.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)))
    await start()
    mounted?.unmount()
    answer(true)
    await Promise.resolve()
    expect(latest).toBe(false)
  })
})
