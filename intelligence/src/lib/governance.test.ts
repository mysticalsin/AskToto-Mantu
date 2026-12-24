import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GovernanceStatusView, SecondPassStatusView } from '../../../src/shared/brain-governance-ipc'
import { mountComponent } from '../../../src/renderer/src/test-helpers/hook-runtime'
import { useSecondPass, type GovernanceBridge } from './governance'

vi.mock('react', async (original) =>
  (await import('../../../src/renderer/src/test-helpers/hook-runtime')).installHookRuntime(
    await original<typeof import('react')>()
  )
)

const policy: GovernanceStatusView = {
  managed: true,
  verified: true,
  enabled: true,
  opportunityPass: false,
  coaching: true,
  employment: 'exclude'
}
const count: SecondPassStatusView = {
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  stoppedBecause: null,
  pending: 3,
  analysed: 1,
  allowed: true
}
const noAnswer = (): Promise<never> => Promise.reject(new Error('The disk did not answer.'))

describe('the policy and the count of past calls arrive apart', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function read(bridge: GovernanceBridge): Promise<ReturnType<typeof useSecondPass>> {
    vi.stubGlobal('window', { intelligence: bridge })
    let page: ReturnType<typeof useSecondPass> | undefined
    const view = mountComponent<Record<string, never>>(() => {
      page = useSecondPass()
      return null
    }, {})
    await view.settle()
    view.unmount()
    return page!
  }

  it('takes the policy when the count fails', async () => {
    const page = await read({ getSecondPassStatus: noAnswer, getGovernance: () => Promise.resolve(policy) })
    expect(page.governance).toEqual(policy)
    expect(page.status).toBeNull()
  })

  it('does not hold the policy back while the count is still being read', async () => {
    const page = await read({
      getSecondPassStatus: () => new Promise(() => undefined),
      getGovernance: () => Promise.resolve(policy)
    })
    expect(page.governance).toEqual(policy)
  })

  it('takes the count when the policy fails', async () => {
    const page = await read({ getSecondPassStatus: () => Promise.resolve(count), getGovernance: noAnswer })
    expect(page.status).toEqual(count)
    expect(page.governance).toBeNull()
  })
})
