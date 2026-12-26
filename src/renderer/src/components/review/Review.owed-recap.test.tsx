/** A past meeting whose summary is still being written must not offer an editor on the cut copy on screen. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { keptRecaps } from '../../lib/kept-recap'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { RecapWriteCoordinator, persistRecapOnExit } from '../../lib/recap-write-coordinator'
import { Review } from '../Review'

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, getSnapshot: () => T): T {
      return actual.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }
  }
})

const render = (text: string, streaming = false, status: 'incomplete' | 'complete' = 'incomplete'): string =>
  renderToStaticMarkup(
    <Review
      lines={[]}
      mode="meeting"
      startedAt={1}
      savedPath="owed.md"
      saveError={null}
      recap={{ id: 'past', prompt: '', text, streaming, error: null }}
      recapStatus={status}
      isPastMeeting
      onGenerateRecap={() => undefined}
      onRetryRecap={() => undefined}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
    />
  )

const EDIT = 'title="Edit these notes"'
const AGAIN = 'title="Regenerate this summary from the transcript"'

describe('Review on a summary that is still being written', () => {
  it('offers no editor while a summary is being generated for the meeting on screen', () => {
    expect(render('Half a sentence', true)).not.toContain(EDIT)
    expect(render('A whole summary.')).toContain(EDIT)
  })

  it('says so and offers no editor and no second summary until that of a left meeting is written', async () => {
    const kept = keptRecaps(vi.fn())
    kept.keep('owed-run', 'recap', { id: 'owed-run', text: 'First line' })
    await persistRecapOnExit({
      action: { runId: 'owed-run', text: 'First line', recapStatus: 'incomplete' },
      path: Promise.resolve('owed.md'),
      isPersisted: () => true,
      markPersisted: vi.fn(),
      create: vi.fn(),
      update: vi.fn(async () => ({ ok: true })),
      coordinator: new RecapWriteCoordinator()
    })
    expect(render('First line')).toContain('This summary is still being written.')
    expect(render('First line')).not.toContain(EDIT)
    // Also over an earlier, whole summary: without the line the button would vanish for no visible reason.
    expect(render('An earlier summary.', false, 'complete')).toContain('This summary is still being written.')
    // A second summary of the same meeting would run beside the first, and the last to end would win.
    expect(render('')).not.toContain('Generate recap')
    expect(render('First line')).not.toContain(AGAIN)

    kept.end('owed-run', true)
    await vi.waitFor(() => expect(render('First line')).toContain(EDIT))
    expect(render('')).toContain('Generate recap')
    expect(render('First line')).toContain(AGAIN)
  })
})
