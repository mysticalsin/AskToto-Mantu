import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { EmptyMeetingNote, NOTHING_TO_SAVE, confirmEmptyDisregard, disregardHandler } from './empty-meeting'

describe('Empty meeting (PE-8)', () => {
  it('explains why there is nothing to save', () => {
    expect(NOTHING_TO_SAVE).toBe('Nothing to save: no speech was heard.')
    const html = renderToStaticMarkup(<EmptyMeetingNote />)
    expect(html).toContain(NOTHING_TO_SAVE)
    expect(html).toContain('role="status"')
  })

  it('asks before an empty meeting is disregarded, and only goes ahead on confirm', async () => {
    const guard = new NavigationGuardService()
    const request = vi.spyOn(guard, 'request').mockResolvedValue('save')
    await expect(confirmEmptyDisregard(guard, 0)).resolves.toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toMatchObject({ kind: 'confirm', destructive: true, saveLabel: 'Disregard' })

    request.mockResolvedValue('cancel')
    await expect(confirmEmptyDisregard(guard, 0)).resolves.toBe(false)
  })

  it('runs the Disregard only after the empty-meeting confirmation says yes', async () => {
    const guard = new NavigationGuardService()
    const request = vi.spyOn(guard, 'request').mockResolvedValue('cancel')
    const onDiscard = vi.fn()
    disregardHandler(guard, 0, onDiscard)()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(onDiscard).not.toHaveBeenCalled()

    request.mockResolvedValue('save')
    disregardHandler(guard, 0, onDiscard)()
    await vi.waitFor(() => expect(onDiscard).toHaveBeenCalledTimes(1))
  })

  it('leaves a meeting with speech to the existing flow, without a second prompt', async () => {
    const guard = new NavigationGuardService()
    const request = vi.spyOn(guard, 'request').mockResolvedValue('cancel')
    await expect(confirmEmptyDisregard(guard, 3)).resolves.toBe(true)
    expect(request).not.toHaveBeenCalled()
  })

  it('does not ask a second time when the meeting has a saved copy, since main asks before deleting it', async () => {
    const guard = new NavigationGuardService()
    const request = vi.spyOn(guard, 'request').mockResolvedValue('cancel')
    await expect(confirmEmptyDisregard(guard, 0, '/notes/meeting.md')).resolves.toBe(true)
    expect(request).not.toHaveBeenCalled()

    const onDiscard = vi.fn()
    disregardHandler(guard, 0, onDiscard, '/notes/meeting.md')()
    await vi.waitFor(() => expect(onDiscard).toHaveBeenCalledTimes(1))
    expect(request).not.toHaveBeenCalled()
  })
})
