/**
 * ForgetPerson: the erasure is irreversible, so once main reports it finished the card must never offer it again,
 * whatever the follow-up refresh does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type El } from '../test-helpers/hook-runtime'
import { ForgetPerson } from './ForgetPerson'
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
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onDone, onError })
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
    expect(onError).not.toHaveBeenCalledWith('Could not forget this person.')
  })

  it('shows the refresh error and keeps the partial result when the refresh rejects', async () => {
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
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onDone, onError })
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
    expect(onError).toHaveBeenCalledWith(
      'Part of the erasure could not finish, but this page could not refresh. Reopen it.'
    )
    expect(onError).not.toHaveBeenCalledWith('Could not forget this person.')
  })

  it('still returns to the confirm step when main refuses the erasure', async () => {
    toto.brainForgetPerson.mockResolvedValueOnce({ ok: false, error: 'Locked' })
    const onError = vi.fn()
    const onDone = vi.fn(async () => {})
    const m = mountComponent(ForgetPerson, { id: 'p1', name: 'Ada', onDone, onError })
    button(m, /Forget this person/).props.onClick()
    await m.settle()
    button(m, /Forget permanently/).props.onClick()
    await m.settle()

    expect(onError).toHaveBeenLastCalledWith('Locked')
    expect(onDone).not.toHaveBeenCalled()
    expect(button(m, /Forget permanently/).props.disabled).toBe(false)
  })
})
