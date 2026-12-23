import { describe, expect, it } from 'vitest'
import { NavigationGuardService } from './navigation-guard'
import { askReviewExit } from './navigation-guard'

const clean = { dirty: false }

describe('leaving the Review of a meeting that was not saved', () => {
  it('asks, and stays when the person cancels', async () => {
    const guard = new NavigationGuardService()
    const outcome = askReviewExit(guard, false, clean, true)
    const request = guard.current()
    expect(request?.title).toBe('This meeting is not saved')
    guard.choose(request!.id, 'cancel')
    expect(await outcome).toEqual({ proceed: false })
  })

  it('leaves only when the person chooses to', async () => {
    const guard = new NavigationGuardService()
    const outcome = askReviewExit(guard, false, clean, true)
    guard.choose(guard.current()!.id, 'save')
    expect(await outcome).toEqual({ proceed: true })
  })

  it('asks nothing for a saved meeting', async () => {
    const guard = new NavigationGuardService()
    expect(await askReviewExit(guard, false, clean, false)).toEqual({ proceed: true })
    expect(guard.current()).toBeNull()
  })
})
