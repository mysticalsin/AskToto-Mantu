import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initialCoachState } from '@shared/live-coach/engine'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { ReviewCoachMount } from './ReviewCoachMount'
import { ReviewCoachSection } from './ReviewCoachSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const T0 = 1_700_000_000_000
const LINES: TranscriptLine[] = [
  { speaker: 'you', text: 'Thanks for joining.', t: T0 },
  { speaker: 'them', text: 'Happy to be here.', t: T0 + 5000 }
]

type Props = Parameters<typeof ReviewCoachMount>[0]
let mounted: Mounted<Props> | null
const onOpenTranscript = vi.fn()

function show(coach: Props['coach']): Mounted<Props> {
  mounted = mountComponent(ReviewCoachMount, {
    lines: LINES,
    startedAt: T0,
    savedPath: '/meetings/a.md',
    meetingTitle: 'Weekly sync',
    coach,
    onOpenTranscript
  })
  return mounted
}

beforeEach(() => {
  vi.stubGlobal('window', {
    toto: {
      outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
      outlookCreateDraft: vi.fn(),
      meetingRecord: { edit: vi.fn() }
    }
  })
  vi.stubGlobal('document', { querySelector: () => null })
})
afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.unstubAllGlobals()
})

describe('ReviewCoachMount', () => {
  it('renders nothing when Review gives it no coach information', () => {
    expect(show(undefined).byType(ReviewCoachSection)).toHaveLength(0)
  })

  it('shows the scorecard section for a past meeting with no snapshot', () => {
    const sections = show({ enabled: true, snapshot: null }).byType(ReviewCoachSection)
    expect(sections).toHaveLength(1)
    const section = sections[0]
    expect(section.props.coach).toBeNull()
    expect(section.props.enabled).toBe(true)
    expect(section.props.meetingTitle).toBe('Weekly sync')
    expect(section.props.savedPath).toBe('/meetings/a.md')
    expect(section.props.youLabel).toBe('You')
  })

  it('hands the live call snapshot to the section', () => {
    const snapshot = { checklist: initialCoachState().checklist, captures: [] }
    const sections = show({ enabled: true, snapshot }).byType(ReviewCoachSection)
    expect(sections).toHaveLength(1)
    expect(sections[0].props.coach).toBe(snapshot)
  })

  it('opens the transcript before it scrolls to a line', () => {
    const sections = show({ enabled: true, snapshot: null }).byType(ReviewCoachSection)
    expect(sections).toHaveLength(1)
    sections[0].props.onJumpTo(T0 + 5000)
    expect(onOpenTranscript).toHaveBeenCalledTimes(1)
  })

  it('links the saved basename with the meeting title', () => {
    const contextLink = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', {
      toto: {
        outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
        outlookCreateDraft: vi.fn(),
        meetingRecord: { edit: vi.fn() },
        liveCoach: { contextLink }
      }
    })
    show({ enabled: true, snapshot: null })
    expect(contextLink).toHaveBeenCalledTimes(1)
    expect(contextLink).toHaveBeenCalledWith({ file: 'a.md', title: 'Weekly sync' })
  })

  it('links a live review with a null title and retries once when main refuses', async () => {
    vi.useFakeTimers()
    try {
      const contextLink = vi
        .fn()
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: true })
      vi.stubGlobal('window', {
        toto: {
          outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
          outlookCreateDraft: vi.fn(),
          meetingRecord: { edit: vi.fn() },
          liveCoach: { contextLink }
        }
      })
      mounted = mountComponent(ReviewCoachMount, {
        lines: LINES,
        startedAt: T0,
        savedPath: '/meetings/a.md',
        meetingTitle: null,
        coach: { enabled: true, snapshot: null },
        onOpenTranscript
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(contextLink).toHaveBeenCalledTimes(1)
      expect(contextLink).toHaveBeenCalledWith({ file: 'a.md', title: null })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(contextLink).toHaveBeenCalledTimes(2)
      expect(contextLink).toHaveBeenLastCalledWith({ file: 'a.md', title: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a null title when the first link is accepted', async () => {
    vi.useFakeTimers()
    try {
      const contextLink = vi.fn(async () => ({ ok: true }))
      vi.stubGlobal('window', {
        toto: {
          outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
          outlookCreateDraft: vi.fn(),
          meetingRecord: { edit: vi.fn() },
          liveCoach: { contextLink }
        }
      })
      mounted = mountComponent(ReviewCoachMount, {
        lines: LINES,
        startedAt: T0,
        savedPath: '/meetings/a.md',
        meetingTitle: null,
        coach: { enabled: true, snapshot: null },
        onOpenTranscript
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(contextLink).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(contextLink).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a null title after the review unmounts', async () => {
    vi.useFakeTimers()
    try {
      const contextLink = vi.fn(async () => ({ ok: false }))
      vi.stubGlobal('window', {
        toto: {
          outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
          outlookCreateDraft: vi.fn(),
          meetingRecord: { edit: vi.fn() },
          liveCoach: { contextLink }
        }
      })
      mounted = mountComponent(ReviewCoachMount, {
        lines: LINES,
        startedAt: T0,
        savedPath: '/meetings/a.md',
        meetingTitle: null,
        coach: { enabled: true, snapshot: null },
        onOpenTranscript
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(contextLink).toHaveBeenCalledTimes(1)
      mounted?.unmount()
      mounted = null
      await vi.advanceTimersByTimeAsync(2_000)
      expect(contextLink).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not link when coaching is off', () => {
    const contextLink = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', {
      toto: {
        outlookWriteStatus: async () => ({ signedIn: true, canDraft: true, canEvent: false }),
        outlookCreateDraft: vi.fn(),
        meetingRecord: { edit: vi.fn() },
        liveCoach: { contextLink }
      }
    })
    show({ enabled: false, snapshot: null })
    expect(contextLink).not.toHaveBeenCalled()
  })
})
