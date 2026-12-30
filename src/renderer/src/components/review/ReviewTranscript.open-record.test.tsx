/** Opening the transcript puts the meeting record above it: what was pressed stays in sight, the record is read once. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type El } from '../../test-helpers/hook-runtime'
import { MeetingRecordPanel } from '../MeetingRecordPanel'
import { ReviewTranscript, TranscriptDisclosure } from './ReviewTranscript'
import { SpeakerLabel } from './SpeakerLabel'

vi.mock('react', async (original) => {
  const { installHookRuntime } = await import('../../test-helpers/hook-runtime')
  const react = installHookRuntime(await original<typeof import('react')>())
  return { ...react, useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }
})

afterEach(() => {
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
    const screen = mountComponent(SpeakerLabel, { file: 'a.md', label: 'Them' })
    screen.one((el) => el.props['aria-label'] === 'Rename speaker Them', 'speaker name').props.onClick()
    await screen.settle()
    const select = vi.fn()
    screen.one((el) => el.type === 'input', 'name box').props.onFocus?.({ currentTarget: { select } })
    expect(select).toHaveBeenCalledTimes(1)
  })
})
