import { afterEach, describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem } from '@shared/live-coach/types'
import { mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { LiveCoachPanel } from './LiveCoachPanel'
import { LiveCoachStrip } from './LiveCoachStrip'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const mounted: Array<Mounted<never>> = []
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount()
})

function open(state: CoachState) {
  const m = mountComponent(LiveCoachStrip as never, { state } as never) as Mounted<never>
  mounted.push(m)
  const button = (): El => {
    const found = m.all().filter((e) => e.type === 'button' && e.props['aria-expanded'] !== undefined)
    expect(found, 'one expand button').toHaveLength(1)
    return found[0] as El
  }
  return { m, button }
}

describe('LiveCoachStrip', () => {
  it('starts collapsed: one line, no panel, button says Open coach', () => {
    const { m, button } = open(initialCoachState())
    expect(m.byType(LiveCoachPanel)).toHaveLength(0)
    expect(button().props['aria-expanded']).toBe(false)
    expect(textOf(button()).trim()).toBe('Open coach')
  })

  it('expands the panel below the line and says Close coach', async () => {
    const { m, button } = open(initialCoachState())
    button().props.onClick()
    await m.settle()
    expect(m.byType(LiveCoachPanel)).toHaveLength(1)
    expect(button().props['aria-expanded']).toBe(true)
    expect(textOf(button()).trim()).toBe('Close coach')
  })

  it('collapses again on a second click', async () => {
    const { m, button } = open(initialCoachState())
    button().props.onClick()
    await m.settle()
    button().props.onClick()
    await m.settle()
    expect(m.byType(LiveCoachPanel)).toHaveLength(0)
    expect(button().props['aria-expanded']).toBe(false)
  })

  it('shows share, checklist progress and commitments in one line', () => {
    const captures: CaptureItem[] = [
      { kind: 'commitment', text: 'send the deck', t: 1, by: 'you', source: 'local' },
      { kind: 'commitment', text: 'book a call', t: 2, by: 'them', source: 'local' },
      { kind: 'pain', text: 'slow reports', t: 3, by: 'them', source: 'local' }
    ]
    const base = initialCoachState()
    const { m } = open({
      ...base,
      youShare: 0.42,
      captures,
      checklist: { ...base.checklist, impact: 'done', nextStep: 'done' }
    })
    const text = m.text()
    expect(text).toContain('42% you')
    expect(text).toContain('2 of 7')
    expect(text).toContain('2 commitments')
  })

  it('shows the idle line instead of numbers before there is enough talk', () => {
    const { m } = open(initialCoachState())
    expect(m.text()).toContain('Listening. I will speak up only when it helps.')
    expect(m.text()).not.toMatch(/\d+% you/)
  })

  it('shows no idle line when the coach is paused, the status row says why', () => {
    for (const status of ['paused-transcript', 'paused-quiet', 'paused-user'] as const) {
      const { m } = open({ ...initialCoachState(), status })
      expect(m.text(), status).not.toContain('I will speak up')
    }
  })
})
