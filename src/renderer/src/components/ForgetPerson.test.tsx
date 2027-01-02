/**
 * ForgetPerson: the erasure is irreversible, so once main reports it finished the card must never offer it again,
 * whatever the follow-up refresh does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type El } from '../test-helpers/hook-runtime'
import { PersonEntitySchema, type BrainRead } from '@shared/brain'
import { BrainRecordPage } from './BrainRecordPage'
import { ForgetPerson, RecordGone } from './ForgetPerson'
import { TextButton } from './ui'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type ToBrain = { brainForgetPerson: ReturnType<typeof vi.fn> }
let toto: ToBrain

beforeEach(() => {
  toto = {
    brainForgetPerson: vi.fn(async () => ({ ok: true, found: true, complete: true, counts: { items: 3, entities: 1 } }))
  }
  vi.stubGlobal('window', { toto })
})
afterEach(() => vi.unstubAllGlobals())

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === TextButton && label.test(String(e.props.children).replace(/,/g, '')), `button ${label}`)

describe('ForgetPerson after the erasure succeeded', () => {
  it('stays on the result when the refresh after the erasure rejects', async () => {
    const onError = vi.fn()
    const onDone = vi.fn(async () => {
      throw new Error('refresh failed')
    })
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onTold: vi.fn(), onDone, onError })
    button(m, /Forget this person/).props.onClick()
    await m.settle()
    button(m, /Forget permanently/).props.onClick()
    await m.settle()

    expect(toto.brainForgetPerson).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    // The irreversible erase already happened: no second "Forget permanently" button may come back.
    expect(m.all().some((e) => e.type === TextButton && /Forget permanently/.test(String(e.props.children)))).toBe(
      false
    )
    expect(m.text()).toContain('Forgotten.')
    expect(onError).toHaveBeenLastCalledWith(null)
    expect(onError).not.toHaveBeenCalledWith('Could not forget this person.')
  })

  it('keeps the partial result when the refresh rejects', async () => {
    toto.brainForgetPerson.mockResolvedValueOnce({
      ok: true,
      found: true,
      complete: false,
      counts: { items: 2, entities: 1 }
    })
    const onError = vi.fn()
    const onDone = vi.fn(async () => {
      throw new Error('refresh failed')
    })
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onTold: vi.fn(), onDone, onError })
    button(m, /Forget this person/).props.onClick()
    await m.settle()
    button(m, /Forget permanently/).props.onClick()
    await m.settle()

    expect(toto.brainForgetPerson).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('Part of the erasure could not finish. Nothing else was lost; try again.')
    expect(
      m.all().some((e) => e.type === TextButton && /Try again/.test(String(e.props.children).replace(/,/g, '')))
    ).toBe(true)
    expect(m.all().some((e) => e.type === TextButton && /Forget permanently/.test(String(e.props.children)))).toBe(
      false
    )
    expect(onError).toHaveBeenLastCalledWith(null)
    expect(onError).not.toHaveBeenCalledWith('Could not forget this person.')
  })

  it('still returns to the confirm step when main refuses the erasure', async () => {
    toto.brainForgetPerson.mockResolvedValueOnce({ ok: false, error: 'Locked' })
    const onError = vi.fn()
    const onDone = vi.fn(async () => {})
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onTold: vi.fn(), onDone, onError })
    button(m, /Forget this person/).props.onClick()
    await m.settle()
    button(m, /Forget permanently/).props.onClick()
    await m.settle()

    expect(onError).toHaveBeenLastCalledWith('Locked')
    expect(onDone).not.toHaveBeenCalled()
    expect(button(m, /Forget permanently/).props.disabled).toBe(false)
  })
})

describe('the result of an erasure that took the record off the page', () => {
  it('is handed over before the page is refreshed', async () => {
    const order: string[] = []
    const m = mountComponent(ForgetPerson, {
      id: 'p1',
      name: 'Ada',
      onTold: (summary: string) => void order.push(summary),
      onDone: async () => void order.push('refreshed'),
      onError: vi.fn()
    })
    button(m, /Forget this person/).props.onClick()
    await m.settle()
    button(m, /Forget permanently/).props.onClick()
    await m.settle()

    expect(order).toEqual(['Forgotten. 4 items removed from the brain.', 'refreshed'])
  })

  it('stands where the record was, instead of the note about a merge', async () => {
    const data = (people: unknown[]): BrainRead => ({ people, accounts: [], deals: [], meetings: [] }) as never
    const props = {
      recordRef: { kind: 'person', id: 'p1' } as const,
      data: data([PersonEntitySchema.parse({ id: 'p1', name: 'Ada' })]),
      onOpenRecord: vi.fn(),
      onRefresh: vi.fn(async () => {}),
      onError: vi.fn(),
      onMerged: vi.fn()
    }
    const m = mountComponent(BrainRecordPage, props as never)
    m.one((e) => e.type === ForgetPerson, 'the erasure card').props.onTold('Forgotten. 4 items removed from the brain.')
    m.update({ ...props, data: data([]) } as never)
    await m.settle()

    const gone = m.one((e) => e.type === RecordGone, 'what stands in place of the record')
    const text = (told: string): string => mountComponent(RecordGone, { told }).text()
    expect(text(gone.props.told)).toBe('Forgotten. 4 items removed from the brain.')
    expect(text('')).toContain('It was merged into another one, or none of its meetings counts for it any more.')
  })
})
