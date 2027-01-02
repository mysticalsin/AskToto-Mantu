import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../../src/renderer/src/test-helpers/hook-runtime'
import { AcceptSuggestion, decisionPayload } from './AcceptSuggestion.tsx'

vi.mock('react', async (original) =>
  (await import('../../../src/renderer/src/test-helpers/hook-runtime')).installHookRuntime(
    await original<typeof import('react')>()
  )
)

describe('AcceptSuggestion buttons', () => {
  afterEach(() => vi.unstubAllGlobals())

  const accept = async (ok: boolean) => {
    vi.stubGlobal('window', { intelligence: { fieldDecision: vi.fn(async () => ({ ok })) } })
    const view = mountComponent(AcceptSuggestion, { entityKind: 'deal', entityId: 'acme', field: 'stage' })
    const buttons = () => view.all().filter((e) => e.type === 'button')
    buttons()[0]!.props.onClick()
    await view.settle()
    return { failed: view.text().includes('failed'), off: buttons().map((b) => b.props.disabled) }
  }

  it('stay off after a decision was taken, so a second click is not refused as failed', async () => {
    expect(await accept(true)).toEqual({ failed: false, off: [true, true] })
  })

  it('say failed and can be pressed again when the decision was refused', async () => {
    expect(await accept(false)).toEqual({ failed: true, off: [false, false] })
  })
})

describe('AcceptSuggestion payload', () => {
  const base = { entityKind: 'deal', entityId: 'acme', field: 'stage' } as const

  it('dismiss carries the value under review so the host refuses a stale dismissal', () => {
    expect(decisionPayload({ ...base, expectedValue: 'proposal' }, 'dismiss')).toEqual({
      ...base,
      decision: 'dismiss',
      expectedValue: 'proposal'
    })
  })

  it('dismiss without a known value sends none rather than guessing', () => {
    expect(decisionPayload(base, 'dismiss')).toEqual({ ...base, decision: 'dismiss' })
  })

  it('accept is unchanged: it never sends a reviewed value', () => {
    expect(decisionPayload({ ...base, expectedValue: 'proposal' }, 'accept')).toEqual({ ...base, decision: 'accept' })
  })
})
