import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  GovernanceStatusView,
  SecondPassStartView,
  SecondPassStatusView
} from '../../../src/shared/brain-governance-ipc'
import {
  deferred,
  elementsOf,
  mountComponent,
  textOf,
  type Deferred,
  type El,
  type Mounted
} from '../../../src/renderer/src/test-helpers/hook-runtime'
import { AnalysePast, AnalysePastView } from '../components/opportunity/AnalysePast'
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

describe('the button that reads past calls', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** The panel as it is drawn now: its words and its one button. The hook runtime does not expand child components. */
  function panel(view: Mounted<Record<string, never>>): { words: string; button: El } {
    const element = view.one((el) => el.type === AnalysePastView, 'panel')
    const drawn = AnalysePastView(element.props as Parameters<typeof AnalysePastView>[0])
    return { words: textOf(drawn), button: elementsOf(drawn).find((el) => el.type === 'button')! }
  }

  /** A person cannot press a disabled button. */
  function press(view: Mounted<Record<string, never>>): void {
    const { button } = panel(view)
    if (!button.props.disabled) (button.props.onClick as () => void)()
  }

  it.each<[string, (answer: Deferred<SecondPassStartView>) => void, string]>([
    ['refused', (a) => a.resolve({ started: false, reason: 'no-provider' }), 'Connect an AI provider first'],
    ['failed', (a) => a.reject(new Error('The disk did not answer.')), 'Could not start the analysis.']
  ])('starts once however often it is pressed, and works again after a %s start', async (_how, answer, said) => {
    const first = deferred<SecondPassStartView>()
    const startSecondPass = vi.fn<() => Promise<SecondPassStartView>>(() => first.promise)
    const bridge: GovernanceBridge = { getSecondPassStatus: () => Promise.resolve(count), startSecondPass }
    vi.stubGlobal('window', { intelligence: bridge })
    const view = mountComponent<Record<string, never>>(AnalysePast, {})
    await view.settle()
    press(view)
    await view.settle()
    press(view)
    expect(startSecondPass).toHaveBeenCalledTimes(1)
    expect(panel(view).button.props.disabled).toBe(true)
    answer(first)
    await view.settle()
    expect(panel(view).words).toContain(said)
    press(view)
    expect(startSecondPass).toHaveBeenCalledTimes(2)
    view.unmount()
  })
})
