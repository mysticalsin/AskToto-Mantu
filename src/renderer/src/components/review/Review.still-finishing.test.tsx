/**
 * Review with no transcript lines must say why: still decoding, a real failure, or a model that worked and heard
 * nothing. "Nothing was transcribed" and "no speech was heard" are only true in the last case.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as drain from '../../lib/listen-stop-drain'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { Review } from '../Review'
import * as empty from './empty-meeting'

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, getSnapshot: () => T): T {
      return actual.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }
  }
})

const publish = (error: string | null, modelFailed = false): void =>
  (drain as unknown as { publishSpeechProblem?: (e: string | null, f: boolean) => void }).publishSpeechProblem?.(
    error,
    modelFailed
  )

const render = (finishingTranscript: boolean, isPastMeeting = false, savedPath: string | null = null): string =>
  renderToStaticMarkup(
    <Review
      lines={[]}
      mode="meeting"
      startedAt={1_700_000_000_000}
      savedPath={savedPath}
      saveError={null}
      recap={null}
      onSave={() => undefined}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      finishingTranscript={finishingTranscript}
      isPastMeeting={isPastMeeting}
    />
  )

afterEach(() => publish(null))

describe('Review with no transcript lines', () => {
  it('says it is still finishing, not that nothing was transcribed, while Stop decodes', () => {
    const html = render(true)
    expect(html).toContain('finishing transcript')
    expect(html).toContain('quitting now loses what is not transcribed yet')
    expect(html).not.toContain('Nothing was transcribed')
  })

  it('says the notes are saved, not that there is nothing to save, once the meeting is saved', () => {
    const html = render(false, false, '/notes/meeting.md')
    expect(html).toContain('Nothing was transcribed. Your own notes are saved.')
    expect(html).not.toContain('nothing to generate or save')
  })

  it('shows the real reason after a failure', () => {
    publish('The speech model could not load.')
    const html = render(false)
    expect(html).toContain('The speech model could not load.')
    expect(html).not.toContain('Nothing was transcribed')
  })

  it('names a failed model even when the banner was already cleared', () => {
    publish(null, true)
    expect(render(false)).toContain('The speech model could not load.')
  })

  it('keeps the plain empty text for an informational note, a model that heard nothing and a past meeting', () => {
    publish('The selected speech model was not ready at Start, so this meeting uses on-device speech.')
    expect(render(false)).toContain('Nothing was transcribed')
    publish('The speech model could not load.')
    expect(render(false, true)).not.toContain('could not load')
  })

  it('does not claim no speech was heard when disregarding a failed meeting', async () => {
    const asked: string[] = []
    const guard = {
      request: async (input: { message: string }) => (asked.push(input.message), 'cancel')
    } as unknown as NavigationGuardService
    const disregard = empty.confirmEmptyDisregard as unknown as (
      g: NavigationGuardService,
      lines: number,
      saved: string | null,
      why?: string
    ) => Promise<boolean>
    await disregard(guard, 0, null, 'The speech model could not load.')
    expect(asked.join(' ')).toContain('The speech model could not load.')
    expect(asked.join(' ')).not.toContain('No speech was heard')
  })
})
