import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerConfirmHost } from '../../ui/confirm-context'
import type { NavigationGuardService } from '../navigation-guard'
import { withCoachOn } from './turn-coach-on'

let unregister = (): void => {}
const answer = (choice: 'save' | 'cancel'): void => {
  unregister = registerConfirmHost({ request: async () => choice } as unknown as NavigationGuardService)
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
afterEach(() => unregister())

describe('a command that needs the coach', () => {
  it('does nothing after No, and turns the coach on and opens after Yes', async () => {
    const patch = vi.fn()
    const open = vi.fn()
    answer('cancel')
    withCoachOn({ liveCoach: false }, patch, undefined, open)
    await settle()
    expect(patch).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    answer('save')
    withCoachOn({ liveCoach: false }, patch, undefined, open)
    await settle()
    expect(patch).toHaveBeenCalledWith({ liveCoach: true })
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens at once while the coach is on, and only says so while the company has it off', () => {
    const open = vi.fn()
    const openSettings = vi.fn()
    withCoachOn({ liveCoach: true }, undefined, openSettings, open)
    withCoachOn({ liveCoach: false, managedKeys: ['liveCoach'] }, undefined, openSettings, open)
    expect(open).toHaveBeenCalledTimes(1)
    expect(openSettings).toHaveBeenCalledWith('modes', 'Live Coach is managed off by your organization.')
  })
})
