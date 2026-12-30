/** Opening the transcript puts the meeting record above it: what was pressed stays in sight, the record is read once. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, provideContext, resetContexts, type El } from '../../test-helpers/hook-runtime'
import { SpeakerNameChoices } from '../SpeakerNameChoices'
import { ConfirmContext } from '../../ui/confirm-context'
import { MeetingRecordPanel } from '../MeetingRecordPanel'
import { ReviewMarks } from './ReviewMarks'
import { ReviewTranscript, reviewFiles, TranscriptDisclosure } from './ReviewTranscript'
import { SavedOwnNotes } from './SavedOwnNotes'
import { SpeakerLabel } from './SpeakerLabel'
import { RecapWriteCoordinator } from '../../lib/recap-write-coordinator'
import { renameSavedSpeaker } from './SpeakerLabel'
import { useOwedRecap } from './useReviewLines'

vi.mock('react', async (original) => {
  const { installHookRuntime } = await import('../../test-helpers/hook-runtime')
  const react = installHookRuntime(await original<typeof import('react')>())
  return { ...react, useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }
})

afterEach(() => {
  resetContexts()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mount = (onOpenChange = vi.fn()) => ({
  onOpenChange,
  screen: mountComponent(ReviewTranscript, {
    savedFile: '2026-10-26-sync.md',
    speechLines: [{ speaker: 'them' as const, text: 'Hello.', t: 1_700_000_000_000 }],
    open: false,
    onOpenChange,
    copied: false,
    copyError: null,
    onCopy: () => {}
  })
})

describe('opening the transcript of a saved meeting', () => {
  it('moves the record above it under the same React keys, so its file is not read again', () => {
    const { screen } = mount()
    const order = (): Array<string | null> =>
      screen
        .all()
        .filter(({ type }) => type === MeetingRecordPanel || type === TranscriptDisclosure)
        .map((element) => (element as El & { key: string | null }).key)
    expect(order()).toEqual(['transcript', 'record'])
    screen.update({ open: true })
    expect(order()).toEqual(['record', 'transcript'])
    screen.update({ open: false })
    expect(order()).toEqual(['transcript', 'record'])
  })

  it('brings what was pressed back into view, because the record changes sides', () => {
    vi.useFakeTimers()
    const scrollIntoView = vi.fn()
    vi.stubGlobal('document', {
      querySelector: (selector: string) => (selector === '[data-transcript]' ? { scrollIntoView } : null)
    })
    const { screen, onOpenChange } = mount()
    const press = (open: boolean): void => {
      screen.byType(TranscriptDisclosure)[0].props.onOpenChange(open)
      vi.runAllTimers()
    }
    press(true)
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start' })
    press(false)
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' })
  })
})

describe('renaming a speaker of a saved meeting', () => {
  it('opens the box with the old name selected, so typing replaces it', async () => {
    const screen = mountComponent(SpeakerLabel, { file: 'a.md', label: 'Them', onRename: vi.fn() })
    screen.one((el) => el.props['aria-label'] === 'Rename speaker Them', 'speaker name').props.onClick()
    await screen.settle()
    const select = vi.fn()
    screen.one((el) => el.type === 'input', 'name box').props.onFocus?.({ currentTarget: { select } })
    expect(select).toHaveBeenCalledTimes(1)
  })
})

describe('a name that another voice of the saved meeting already has', () => {
  const lines = [
    { speaker: 'them' as const, name: 'Ada Quill', text: 'Hello.', t: 1_700_000_000_000 },
    { speaker: 'you' as const, name: 'Bo Reed', text: 'Hi.', t: 1_700_000_001_000 }
  ]

  /** The transcript rows, and what was asked and renamed. */
  function rows(answer: boolean) {
    const asked: string[] = []
    const renameSavedSpeaker = vi.fn(async () => ({ ok: true }))
    provideContext(ConfirmContext, async (input: { title: string }) => (asked.push(input.title), answer))
    vi.stubGlobal('window', { toto: { renameSavedSpeaker } })
    const open = mountComponent(TranscriptDisclosure, {
      file: 'a.md',
      speechLines: lines,
      open: true,
      onOpenChange: () => {},
      copied: false,
      copyError: null,
      onCopy: () => {}
    })
    const memo = open.one((el) => !!el.props.choiceLabels, 'rows')
    const screen = mountComponent((memo.type as unknown as { type: (p: unknown) => unknown }).type, memo.props)
    const click = async (current: string, to: string): Promise<void> => {
      screen
        .byType(SpeakerNameChoices)
        .find((el) => el.props.current === current)!
        .props.onChoose(to)
      await screen.settle()
    }
    return { asked, renameSavedSpeaker, click, screen }
  }

  it('is asked about on a chip, naming both, and nothing is renamed on no', async () => {
    const { asked, renameSavedSpeaker, click } = rows(false)
    await click('Bo Reed', 'Ada Quill')
    expect(asked).toEqual(['Merge Bo Reed into Ada Quill?'])
    expect(renameSavedSpeaker).not.toHaveBeenCalled()
  })

  it('is renamed after a yes, and typed in the box it is asked about too', async () => {
    const { asked, renameSavedSpeaker, click, screen } = rows(true)
    await click('Bo Reed', 'Ada Quill')
    const label = screen.byType(SpeakerLabel).find((el) => el.props.label === 'Bo Reed')!
    await label.props.onRename?.('Bo Reed', 'ada quill')
    expect(asked).toEqual(['Merge Bo Reed into Ada Quill?', 'Merge Bo Reed into Ada Quill?'])
    expect(renameSavedSpeaker.mock.calls).toEqual([
      ['a.md', 'Bo Reed', 'Ada Quill'],
      ['a.md', 'Bo Reed', 'Ada Quill']
    ])
  })

  it('a name no voice has stays one click', async () => {
    const { asked, renameSavedSpeaker, click } = rows(false)
    await click('Bo Reed', 'Cy Lane')
    expect(asked).toEqual([])
    expect(renameSavedSpeaker).toHaveBeenCalledWith('a.md', 'Bo Reed', 'Cy Lane')
  })
})

describe('the record of a meeting whose summary is made while it is open', () => {
  it('is read again when the summary lands in the file', async () => {
    const get = vi.fn(async () => null)
    vi.stubGlobal('window', { toto: { meetingRecord: { get } } })
    const screen = mountComponent(MeetingRecordPanel, { file: 'a.md', onJump: () => {} })
    await screen.settle()
    expect(get).toHaveBeenCalledTimes(1)
    // The write as App does it.
    await new RecapWriteCoordinator().write('a.md', 'r1', async () => ({ ok: true }))
    screen.update({})
    await screen.settle()
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe("the person's own notes on the page after a call", () => {
  const at = new Date(2026, 9, 26, 10, 0, 5).getTime()
  const speechLines = [
    { speaker: 'them' as const, text: 'Hello.', t: at },
    { speaker: 'you' as const, text: 'Terms next.', t: at + 30_000 }
  ]

  it('come from the saved file as soon as the meeting is saved, as on the page from History', () => {
    const screen = mountComponent(ReviewTranscript, {
      savedFile: null,
      notesFile: '2026-10-26-sync.md',
      speechLines,
      open: false,
      onOpenChange: () => {},
      copied: false,
      copyError: null,
      onCopy: () => {}
    })
    expect(screen.byType(SavedOwnNotes).map((el) => el.props.file)).toEqual(['2026-10-26-sync.md'])
    // A name button writes to the saved file too: the names on screen may exist only there.
    const transcript = screen.byType(TranscriptDisclosure)[0].props
    expect([transcript.file, transcript.renameFile]).toEqual([null, '2026-10-26-sync.md'])
  })

  it('rename the voice on screen where only the summary is kept: the file has no line to rename', () => {
    const screen = mountComponent(ReviewTranscript, {
      ...reviewFiles('/meetings/2026-10-26-sync.md', false, true),
      speechLines,
      open: false,
      onOpenChange: () => {},
      copied: false,
      copyError: null,
      onCopy: () => {}
    })
    expect(screen.byType(SavedOwnNotes).map((el) => el.props.file)).toEqual(['2026-10-26-sync.md'])
    expect(screen.byType(TranscriptDisclosure)[0].props.renameFile).toBeNull()
  })

  it('show the scratchpad and the marked moments, and a marked moment opens its line', async () => {
    const ownNotes = '## Scratchpad notes\n\n- Ask for terms\n\n## Marked moments\n\n- 10:00:20: price'
    vi.stubGlobal('window', { toto: { recallRead: async () => ({ ok: true, ownNotes }) } })
    const onJump = vi.fn()
    const screen = mountComponent(SavedOwnNotes, { file: '2026-10-26-sync.md', speechLines, onJump })
    await screen.settle()

    const buttons = screen.all().filter((el) => el.type === 'button')
    expect(buttons).toHaveLength(1)
    ;(buttons[0] as El).props.onClick()
    expect(onJump).toHaveBeenCalledWith(at + 30_000)
  })

  // What the file of a meeting with a summary gives back: its marks sit inside the summary there.
  it.each([
    '',
    '## Scratchpad notes\n\n- Ask for terms'
  ])('keep the marked moments after the save when the file sections do not hold them (%j)', async (ownNotes) => {
    vi.stubGlobal('window', { toto: { recallRead: async () => ({ ok: true, ownNotes }) } })
    const page = mountComponent(ReviewTranscript, {
      savedFile: null,
      notesFile: '2026-10-26-sync.md',
      startedAt: at,
      speechLines,
      open: false,
      onOpenChange: () => {},
      copied: false,
      copyError: null,
      onCopy: () => {}
    })
    const screen = mountComponent(SavedOwnNotes, page.byType(SavedOwnNotes)[0].props as never)
    await screen.settle()

    expect(screen.byType(ReviewMarks)).toHaveLength(1)
  })
})

describe('the summary on screen after a speaker is renamed in the saved meeting', () => {
  const before = '## Summary\n\nSpeaker 2 will send the plan.'
  const after = '## Summary\n\nAda Quill will send the plan.'

  /** The page's summary as Review holds it: what is shown, and what is done with a new text. */
  function page(savedPath: string) {
    const setEdited = vi.fn()
    const onSaved = vi.fn()
    const follow = vi.fn()
    const recallRead = vi.fn(async () => ({ ok: true, recap: after }))
    vi.stubGlobal('window', { toto: { recallRead, renameSavedSpeaker: vi.fn(async () => ({ ok: true })) } })
    function Summary(): null {
      useOwedRecap(savedPath, false, before, before, setEdited, onSaved, follow)
      return null
    }
    return { setEdited, onSaved, follow, recallRead, screen: mountComponent(Summary, {}) }
  }

  it('is the text the file holds, without opening the page again', async () => {
    const { setEdited, onSaved, screen } = page('/meetings/a.md')
    await renameSavedSpeaker('a.md', 'Speaker 2', 'Ada Quill')
    await screen.settle()
    const change = setEdited.mock.calls[0]?.[0] as (held: object | null) => object
    expect(change(null)).toEqual({ base: before, text: after, renamed: true })
    expect(onSaved.mock.calls).toEqual([[after, false]])
  })

  it('does not count as an edit of the notes, and keeps an earlier edit counted', async () => {
    const { setEdited, screen } = page('/meetings/a.md')
    await renameSavedSpeaker('a.md', 'Speaker 2', 'Ada Quill')
    await screen.settle()
    // Regenerate asks about replacing edited notes unless the copy came from renames alone.
    const change = setEdited.mock.calls[0]?.[0] as (held: object | null) => { renamed?: boolean }
    expect(change({ base: before, text: before, renamed: true }).renamed).toBe(true)
    expect(change({ base: before, text: before }).renamed).toBeFalsy()
  })

  it('is changed in an open editor too, so saving does not write the old name back', async () => {
    const { follow, screen } = page('/meetings/a.md')
    await renameSavedSpeaker('a.md', 'Speaker 2', 'Ada Quill')
    await screen.settle()
    const change = follow.mock.calls[0]?.[0] as ((text: string) => string) | undefined
    // The editor as opened and untouched is what the file holds now.
    expect(change?.(before)).toBe(after)
    // A line the person typed keeps their words and takes the new name; another number is another voice.
    expect(change?.(`${before}\nAsk Them (Speaker 2), not Speaker 20.`)).toBe(
      `${after}\nAsk Ada Quill, not Speaker 20.`
    )
  })

  it('is left alone for another meeting and for a name it does not hold', async () => {
    const { setEdited, recallRead, screen } = page('/meetings/a.md')
    await renameSavedSpeaker('b.md', 'Speaker 2', 'Ada Quill')
    await renameSavedSpeaker('a.md', 'Speaker 3', 'Bo Reed')
    await screen.settle()
    expect(recallRead).not.toHaveBeenCalled()
    expect(setEdited).not.toHaveBeenCalled()
  })
})

describe('the invitees offered as names in a transcript', () => {
  function open(file: string | null) {
    const meetingActiveAttendees = vi.fn(async () => ({ attendees: ['Sera Voss'] }))
    vi.stubGlobal('window', { toto: { meetingActiveAttendees } })
    vi.useFakeTimers()
    mountComponent(TranscriptDisclosure, {
      file,
      startedAt: 1_700_000_000_000,
      speechLines: [],
      open: true,
      onOpenChange: () => {},
      copied: false,
      copyError: null,
      onCopy: () => {}
    })
    return meetingActiveAttendees
  }

  it('are asked for by the start of the recording on the page after a call', () => {
    expect(open(null)).toHaveBeenCalledWith(1_700_000_000_000)
  })

  it('are not asked for on a meeting opened from History', () => {
    expect(open('2026-10-26-sync.md')).not.toHaveBeenCalled()
  })
})
