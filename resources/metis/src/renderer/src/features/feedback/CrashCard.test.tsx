import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { CrashCard } from './CrashCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function press(label: string, view: ReturnType<typeof mountComponent>): void {
  const button = view.one((el) => el.type === 'button' && String(el.props.children) === label, label)
  button.props.onClick?.({})
}

describe('CrashCard', () => {
  const offer = vi.fn(async () => ({ offer: true, kind: 'crash' as const }))
  const ack = vi.fn(async () => ({ ok: true }))

  afterEach(() => {
    offer.mockClear()
    ack.mockClear()
    vi.unstubAllGlobals()
  })

  function mount(captureActive: boolean, onOpen = vi.fn()) {
    vi.stubGlobal('window', { toto: { feedbackCrashOffer: offer, feedbackCrashAck: ack } })
    return mountComponent(CrashCard, { captureActive, onOpen })
  }

  it('stays hidden and does not ask while capture is active', async () => {
    const view = mount(true)
    await view.settle()
    expect(offer).not.toHaveBeenCalled()
    expect(ack).not.toHaveBeenCalled()
    expect(view.text()).toBe('')
    view.unmount()
  })

  it('asks once capture is idle and neither button sends', async () => {
    const onOpen = vi.fn()
    const view = mount(false, onOpen)
    await view.settle()
    expect(offer).toHaveBeenCalledTimes(1)
    expect(view.text()).toContain('Métis closed unexpectedly. Send a report?')
    expect(ack).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
    press('Not now', view)
    await view.settle()
    expect(ack).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    expect(view.text()).toBe('')
    view.unmount()
  })

  it('acknowledges and opens a crash draft from Review report', async () => {
    const onOpen = vi.fn()
    const view = mount(false, onOpen)
    await view.settle()
    press('Review report', view)
    await view.settle()
    expect(ack).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith('crash')
    expect(view.text()).toBe('')
    view.unmount()
  })

  it('hides a card that was offered when capture starts again, without acknowledging', async () => {
    const view = mount(false)
    await view.settle()
    expect(view.text()).toContain('Send a report?')
    view.update({ captureActive: true })
    await view.settle()
    expect(view.text()).toBe('')
    expect(ack).not.toHaveBeenCalled()
    view.update({ captureActive: false })
    await view.settle()
    expect(view.text()).toContain('Send a report?')
    expect(offer).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('stays hidden when the offer is false, throws, or the bridge is missing', async () => {
    offer.mockResolvedValueOnce({ offer: false })
    const denied = mount(false)
    await denied.settle()
    expect(denied.text()).toBe('')
    denied.unmount()

    offer.mockRejectedValueOnce(new Error('timeout'))
    const broken = mount(false)
    await broken.settle()
    expect(broken.text()).toBe('')
    expect(ack).not.toHaveBeenCalled()
    broken.unmount()

    vi.stubGlobal('window', { toto: {} })
    const missing = mountComponent(CrashCard, { captureActive: false, onOpen: vi.fn() })
    await missing.settle()
    expect(missing.text()).toBe('')
    missing.unmount()
  })
})
