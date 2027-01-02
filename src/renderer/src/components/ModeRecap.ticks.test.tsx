import { describe, expect, it, vi } from 'vitest'
import { mountComponent, type El, type Props } from '../test-helpers/hook-runtime'
import { modeRecapSections, ModeRecapView } from './ModeRecap'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const isCard = (el: El): boolean => (el.type as { name?: string }).name === 'ActionItemsSectionCard'

function cards(markdown: string, onActionToggle?: (index: number, done: boolean) => void) {
  const view = mountComponent<Parameters<typeof ModeRecapView>[0]>(ModeRecapView, {
    mode: 'sales',
    sections: modeRecapSections(markdown, 'sales'),
    onActionToggle
  })
  return view
    .all()
    .filter(isCard)
    .map((el) => mountComponent(el.type as (props: Props) => unknown, el.props))
}

const ticks = (card: ReturnType<typeof cards>[number]): El[] => card.all().filter((el) => el.type === 'button')

describe('action item ticks', () => {
  const two = '## Action items\n- Send it\n- Book it\n## Next steps\n- [x] Call Acme'

  it('tells the caller which item, counted across the action sections, and shows what the text says', () => {
    const toggle = vi.fn()
    const found = cards(two, toggle)
    for (const card of found) for (const tick of ticks(card)) tick.props.onClick()
    expect(toggle.mock.calls).toEqual(
      expect.arrayContaining([
        [0, true],
        [1, true],
        [2, false]
      ])
    )
    expect(toggle).toHaveBeenCalledTimes(3)

    const card = cards('## Action items\n- [ ] Send it', toggle)[0]!
    card.update({ body: '- [x] Send it' })
    expect(ticks(card)[0]!.props['aria-pressed']).toBe(true)
    card.update({ body: '- [ ] Send it' })
    expect(ticks(card)[0]!.props['aria-pressed']).toBe(false)
  })

  it('keeps a tick on screen when the text cannot be saved', async () => {
    const card = cards('## Action items\n- Send it')[0]!
    ticks(card)[0]!.props.onClick()
    await card.settle()
    expect(ticks(card)[0]!.props['aria-pressed']).toBe(true)
  })
})
