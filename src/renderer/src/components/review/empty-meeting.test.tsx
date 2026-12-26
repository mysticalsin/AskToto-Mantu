import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { NavigationGuardService } from '../../lib/navigation-guard'
import {
  ALREADY_SAVED,
  EmptyMeetingNote,
  NOTHING_TO_SAVE,
  NOTHING_TO_SAVE_OR_GENERATE,
  ReviewSaveButton,
  SAVED_TITLE,
  WAIT_FOR_SUMMARY,
  coachingCanGenerate,
  confirmEmptyDisregard,
  disregardHandler,
  saveBlockedReason
} from './empty-meeting'

describe('Empty meeting (PE-8)', () => {
  it('explains why there is nothing to save', () => {
    expect(NOTHING_TO_SAVE).toBe('Nothing to save: no speech was heard.')
    const html = renderToStaticMarkup(<EmptyMeetingNote />)
    expect(html).toContain('Nothing was transcribed, so there is nothing to generate or save.')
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

  it('offers coaching only for committed speech, never blank or provisional lines', () => {
    expect(coachingCanGenerate([])).toBe(false)
    expect(coachingCanGenerate([{ text: '   ' }])).toBe(false)
    expect(coachingCanGenerate([{ text: 'hello', provisional: true }])).toBe(false)
    expect(coachingCanGenerate([{ text: 'hello', provisional: true }, { text: ' \n ' }])).toBe(false)
    expect(coachingCanGenerate([{ text: 'The pilot starts Friday.' }])).toBe(true)
  })

  it('MEETINGS-AC-31: shows a quiet Saved mark, not a greyed Save button, once the meeting is saved', () => {
    const saved = renderToStaticMarkup(
      <ReviewSaveButton onSave={() => undefined} lines={2} savedPath="/notes/meeting.md" streaming={false} />
    )
    expect(saved).not.toContain('<button')
    expect(saved).toContain('role="status"')
    expect(saved).toContain(`title="${SAVED_TITLE}"`)
    // The visible label, not the title attribute (which also contains the word).
    expect(saved).toContain('Saved</span>')
    expect(SAVED_TITLE).toBe('Saved automatically to your meetings folder.')
  })

  it('MEETINGS-AC-31: keeps Save as a button while the meeting is not saved yet', () => {
    const unsaved = renderToStaticMarkup(
      <ReviewSaveButton onSave={() => undefined} lines={2} savedPath={null} streaming={false} />
    )
    expect(unsaved).toContain('<button')
    expect(unsaved).toContain('>Save</span>')
    expect(unsaved).not.toContain('role="status"')
  })

  it('names every reason Save stays disabled, and lets a real listen through', () => {
    expect(saveBlockedReason(0, null, false)).toBe(NOTHING_TO_SAVE_OR_GENERATE)
    expect(saveBlockedReason(2, '/notes/meeting.md', true)).toBe(ALREADY_SAVED)
    expect(saveBlockedReason(2, null, true)).toBe(WAIT_FOR_SUMMARY)
    expect(saveBlockedReason(1, null, false)).toBeUndefined()
  })
})
