import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONVERSATION_MODES } from '@shared/ipc'
import type { TranscriptLine } from '@shared/ipc'
import { NavigationGuardService } from '../../lib/navigation-guard'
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

const SPEECH: TranscriptLine = { speaker: 'you', text: 'The pilot starts Friday.', t: 1_700_000_000_000 }
const MEETING_RECAP = '## Outcome\nThe pilot starts Friday.\n## Decisions\nShip the pilot.'
const COLD_RECAP = '## How the call went\nThey asked for a follow-up.\n## Objections\nNo budget this quarter.'
const COACHING = '## What to improve\nBe more direct.'

function renderReview(mode: string, extras: { past?: boolean; cold?: boolean; recap?: string } = {}): string {
  const cold = extras.cold
    ? {
        coaching: { id: 'coach', prompt: '', text: COACHING, streaming: false, error: null },
        booking: null,
        onBookMeetings: () => undefined
      }
    : undefined
  return renderToStaticMarkup(
    <Review
      mode={mode}
      lines={[SPEECH]}
      startedAt={1_700_000_000_000}
      savedPath={extras.past ? 'notes/synthetic.md' : null}
      saveError={null}
      recap={{ id: 'recap', prompt: '', text: extras.recap ?? MEETING_RECAP, streaming: false, error: null }}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      isPastMeeting={extras.past}
      meetingMeta={extras.past ? { title: 'Older note', date: '2026-01-02' } : undefined}
      coldCall={cold}
      onGenerateFollowup={() => undefined}
    />
  )
}

describe('Review shows one summary, and only that meeting mode block', () => {
  // The page shows a running duration: two renders on either side of a second would differ.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_060_000 })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('hides the cold-call block for every mode except cold-call, even if coaching was passed in', () => {
    for (const mode of CONVERSATION_MODES) {
      if (mode === 'cold-call') continue
      const html = renderReview(mode, { cold: true })
      expect(html.match(/data-review-summary=/g)?.length, mode).toBe(1)
      expect(html, mode).toContain('Summary')
      expect(html, mode).not.toContain('Cold call coaching')
      expect(html, mode).not.toContain('Cold call summary')
      expect(html, mode).not.toContain('Be more direct')
      expect(html, mode).toContain('The pilot starts Friday.')
    }
  })

  it('keeps the cold-call coaching block when the meeting ran in cold-call mode', () => {
    const html = renderReview('cold-call', { cold: true, recap: COLD_RECAP })
    expect(html.match(/data-review-summary=/g)?.length).toBe(1)
    expect(html).toContain('Cold call summary')
    expect(html).toContain('Cold call coaching')
    expect(html).toContain('Be more direct')
    expect(html.indexOf('Cold call summary')).toBeLessThan(html.indexOf('Cold call coaching'))
  })

  it('reopens a cold-call meeting on its own summary and does not invent a second coaching block', () => {
    const html = renderReview('cold-call', { past: true, recap: COLD_RECAP })
    expect(html).toContain('Cold call summary')
    expect(html).toContain('They asked for a follow-up.')
    expect(html).not.toContain('Cold call coaching')
  })

  it('reopens a meeting on the meeting summary when that is the mode it was saved with', () => {
    const html = renderReview('meeting', { past: true, cold: true })
    expect(html).toContain('Meeting summary')
    expect(html).not.toContain('Cold call coaching')
    expect(html).not.toContain('Cold call summary')
  })

  it('does not announce a cold-call region to assistive tech for any other mode', () => {
    const shown = renderReview('sales', { cold: true })
    const plain = renderReview('sales')
    expect(shown).toBe(plain)
    expect(shown).not.toContain('Cold call coaching')
  })
})
