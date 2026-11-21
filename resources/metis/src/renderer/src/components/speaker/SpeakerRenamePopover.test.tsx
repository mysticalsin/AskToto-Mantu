import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { mountComponent, type El } from '../../test-helpers/hook-runtime'
import { TextButton } from '../ui'
import { SPEAKER_COPY } from './speaker-copy'
import { SpeakerChip } from './SpeakerChip'
import { SpeakerRenamePopover } from './SpeakerRenamePopover'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SCOPE: SpeakerScope = { kind: 'live', startedAt: 1_700_000_000_000 }
type Toto = Record<string, ReturnType<typeof vi.fn>>
let toto: Toto

beforeEach(() => {
  toto = {
    getSpeakerSuggestions: vi.fn(async () => ({ source: 'calendar', names: ['Jane Doe', 'Alex Test'] })),
    getSettings: vi.fn(async () => ({ speakerId: { enabled: true, saveVoiceprints: false } })),
    setSettings: vi.fn(async () => ({})),
    renameSpeaker: vi.fn(async () => ({ ok: true, renamedLines: 0, remembered: false })),
    speakerThisIsMe: vi.fn(async () => ({ ok: true, relabel: { 'Speaker 2': 'Tony', '': 'Speaker 3' } })),
    speakerNotMe: vi.fn(async () => ({ ok: true, relabel: { '': 'Speaker 3' } }))
  }
  vi.stubGlobal('window', { toto })
})
afterEach(() => vi.unstubAllGlobals())

type Popover = ReturnType<typeof mountComponent>
/** The one element matching, or a failed expectation naming what is missing. */
function one(m: Popover, match: (e: El) => boolean, what: string): El {
  const found = m.all().filter(match)
  expect(found, `expected exactly one ${what}`).toHaveLength(1)
  return found[0] as El
}
const props = () => ({ scope: SCOPE, from: 'Speaker 2', onClose: vi.fn(), onRenamed: vi.fn() })
const input = (m: Popover): El => one(m, (e) => e.type === 'input' && e.props.type === 'text', 'name input')
const checkbox = (m: Popover): El => one(m, (e) => e.type === 'input' && e.props.type === 'checkbox', 'remember box')
const save = (m: Popover): El => one(m, (e) => e.type === TextButton && e.props.children === 'Save', 'Save button')
const type = (m: Popover, value: string): void => input(m).props.onChange({ target: { value } })
const enter = (m: Popover): void => input(m).props.onKeyDown({ key: 'Enter', preventDefault: () => undefined })

describe('the rename popover', () => {
  it('typing a name and pressing Enter renames once, with remember off', async () => {
    const p = props()
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    enter(m)
    await m.settle()
    expect(toto.renameSpeaker).toHaveBeenCalledTimes(1)
    expect(toto.renameSpeaker).toHaveBeenCalledWith({
      scope: SCOPE,
      from: 'Speaker 2',
      to: 'Jane Doe',
      remember: false
    })
    expect(p.onRenamed).toHaveBeenCalledWith({ from: 'Speaker 2', to: 'Jane Doe' })
    expect(m.text()).toContain('Renamed in this meeting.')
  })

  it('shows the suggestions from the invite, and clicking one fills the name without submitting', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.suggestionsHeader)
    one(m, (e) => e.type === 'button' && e.props.children === 'Alex Test', 'suggestion').props.onClick()
    await m.settle()
    expect(input(m).props.value).toBe('Alex Test')
    expect(toto.renameSpeaker).not.toHaveBeenCalled()
  })

  it('shows no suggestions header when the invite gave none', async () => {
    toto.getSpeakerSuggestions.mockResolvedValueOnce({ source: 'none', names: [] })
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(m.text()).not.toContain(SPEAKER_COPY.suggestionsHeader)
  })

  it('ticking remember shows the consent line, unticking hides it, and Save sends remember without touching settings', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(m.text()).not.toContain(SPEAKER_COPY.consent)
    checkbox(m).props.onChange({ target: { checked: true } })
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.consent)
    checkbox(m).props.onChange({ target: { checked: false } })
    await m.settle()
    expect(m.text()).not.toContain(SPEAKER_COPY.consent)

    checkbox(m).props.onChange({ target: { checked: true } })
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(toto.renameSpeaker).toHaveBeenCalledWith({ scope: SCOPE, from: 'Speaker 2', to: 'Jane Doe', remember: true })
    // Remembering one voice never switches on saving voiceprints for later meetings.
    expect(toto.setSettings).not.toHaveBeenCalled()
  })

  it('says in plain words that only this voice is saved, whatever the saving setting is', async () => {
    for (const saveVoiceprints of [false, true]) {
      toto.getSettings.mockResolvedValue({ speakerId: { enabled: true, saveVoiceprints } })
      const m = mountComponent(SpeakerRenamePopover, props())
      await m.settle()
      checkbox(m).props.onChange({ target: { checked: true } })
      await m.settle()
      expect(m.text()).toContain(SPEAKER_COPY.consent)
      expect(SPEAKER_COPY.consent).toContain('only this voice')
    }
    expect(toto.setSettings).not.toHaveBeenCalled()
  })

  it('hides the remember tick in a saved meeting while saving voiceprints is off, and says why', async () => {
    const m = mountComponent(SpeakerRenamePopover, { ...props(), scope: { kind: 'saved', file: '2026-11-01-sync.md' } })
    await m.settle()
    expect(m.all().filter((e) => e.type === 'input' && e.props.type === 'checkbox')).toHaveLength(0)
    expect(m.text()).toContain(SPEAKER_COPY.savedNeedsSaving)
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(toto.renameSpeaker).toHaveBeenCalledWith(expect.objectContaining({ remember: false }))
  })

  it('shows the remember tick in a saved meeting while saving voiceprints is on', async () => {
    toto.getSettings.mockResolvedValue({ speakerId: { enabled: true, saveVoiceprints: true }, managedKeys: [] })
    const m = mountComponent(SpeakerRenamePopover, { ...props(), scope: { kind: 'saved', file: '2026-11-01-sync.md' } })
    await m.settle()
    expect(checkbox(m)).toBeDefined()
    expect(m.text()).not.toContain(SPEAKER_COPY.savedNeedsSaving)
  })

  it('hides the remember tick in a live meeting when the organisation locked saving off', async () => {
    toto.getSettings.mockResolvedValue({
      speakerId: { enabled: true, saveVoiceprints: false },
      managedKeys: ['speakerId']
    })
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(m.all().filter((e) => e.type === 'input' && e.props.type === 'checkbox')).toHaveLength(0)
    expect(m.text()).toContain(SPEAKER_COPY.savingLocked)
  })

  it('keeps the remember tick in a live meeting when saving is off but not locked', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(checkbox(m)).toBeDefined()
  })

  it.each([['Speaker 4'], ['__operator__'], ['You'], ['   ']])('disables Save for the name %j', async (name) => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(save(m).props.disabled).toBe(true)
    type(m, name)
    await m.settle()
    expect(save(m).props.disabled).toBe(true)
    enter(m)
    await m.settle()
    expect(toto.renameSpeaker).not.toHaveBeenCalled()
  })

  it('enables Save for a real name', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    expect(save(m).props.disabled).toBe(false)
  })

  it('a failed rename shows the failure note and keeps the popover open', async () => {
    toto.renameSpeaker.mockResolvedValueOnce({ ok: false, reason: 'failed' })
    const p = props()
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.failed)
    expect(p.onRenamed).not.toHaveBeenCalled()
    expect(p.onClose).not.toHaveBeenCalled()
    expect(save(m).props.disabled).toBe(false) // can try again
  })

  it('a rename that throws is a failure too', async () => {
    toto.renameSpeaker.mockRejectedValueOnce(new Error('bridge gone'))
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.failed)
  })

  it('says when the speaker is gone from the meeting', async () => {
    toto.renameSpeaker.mockResolvedValueOnce({ ok: false, reason: 'unknown-speaker' })
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.unknownSpeaker)
  })

  it.each([
    [{ ok: true, renamedLines: 0, remembered: true }, 'Renamed. Métis will recognise this voice next time.'],
    [
      { ok: true, renamedLines: 0, remembered: false, rememberBlocked: 'need-more-speech' },
      'Renamed. Not enough speech yet to remember this voice.'
    ],
    [
      { ok: true, renamedLines: 2, remembered: false, rememberBlocked: 'no-voice-data' },
      'Renamed. This meeting has no saved voice data, so the voice was not remembered.'
    ]
  ])('shows the right note after a rename: %j', async (result, note) => {
    toto.renameSpeaker.mockResolvedValueOnce(result)
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    type(m, 'Jane Doe')
    await m.settle()
    save(m).props.onClick()
    await m.settle()
    expect(m.text()).toContain(note)
  })

  it('Escape and Cancel close it without sending anything', async () => {
    const p = props()
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    one(m, (e) => e.props.role === 'dialog', 'dialog').props.onKeyDown({
      key: 'Escape',
      stopPropagation: () => undefined
    })
    expect(p.onClose).toHaveBeenCalledTimes(1)
    one(m, (e) => e.type === TextButton && e.props.children === 'Cancel', 'Cancel').props.onClick()
    expect(p.onClose).toHaveBeenCalledTimes(2)
    expect(toto.renameSpeaker).not.toHaveBeenCalled()
  })

  it('asks for suggestions for its own scope, and ignores a late answer after it closed', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    expect(toto.getSpeakerSuggestions).toHaveBeenCalledWith(SCOPE)
    m.unmount()
    await m.settle() // a late answer after unmount must not throw
  })
})

describe('This is me and Not me', () => {
  const textButton = (m: Popover, label: string): El =>
    one(m, (e) => e.type === TextButton && e.props.children === label, `${label} button`)

  it('This is me on a room voice marks it as you and hands the relabel to the screen', async () => {
    const p = { ...props(), mic: true, onRelabel: vi.fn() }
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    textButton(m, SPEAKER_COPY.thisIsMe).props.onClick()
    await m.settle()
    expect(toto.speakerThisIsMe).toHaveBeenCalledWith({ scope: SCOPE, label: 'Speaker 2' })
    expect(p.onRelabel).toHaveBeenCalledWith({ 'Speaker 2': 'Tony', '': 'Speaker 3' })
    expect(m.text()).toContain(SPEAKER_COPY.thisIsMeDone)
    expect(toto.renameSpeaker).not.toHaveBeenCalled()
  })

  it('on the owner line shows Not me alone, and marks the voice as another speaker', async () => {
    const p = { ...props(), owner: true, from: 'Tony', onRelabel: vi.fn() }
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    expect(m.all().filter((e) => e.type === 'input')).toHaveLength(0)
    expect(m.all().filter((e) => e.type === TextButton && e.props.children === SPEAKER_COPY.thisIsMe)).toHaveLength(0)
    textButton(m, SPEAKER_COPY.notMe).props.onClick()
    await m.settle()
    expect(toto.speakerNotMe).toHaveBeenCalledWith({ scope: SCOPE })
    expect(p.onRelabel).toHaveBeenCalledWith({ '': 'Speaker 3' })
    expect(m.text()).toContain(SPEAKER_COPY.notMeDone)
  })

  it('a them line has no This is me', async () => {
    const m = mountComponent(SpeakerRenamePopover, props())
    await m.settle()
    expect(m.all().filter((e) => e.type === TextButton && e.props.children === SPEAKER_COPY.thisIsMe)).toHaveLength(0)
  })

  it('a refusal shows the failure note and changes no lines', async () => {
    toto.speakerThisIsMe.mockResolvedValueOnce({ ok: false, reason: 'unknown-speaker' })
    const p = { ...props(), mic: true, onRelabel: vi.fn() }
    const m = mountComponent(SpeakerRenamePopover, p)
    await m.settle()
    textButton(m, SPEAKER_COPY.thisIsMe).props.onClick()
    await m.settle()
    expect(m.text()).toContain(SPEAKER_COPY.unknownSpeaker)
    expect(p.onRelabel).not.toHaveBeenCalled()
  })
})

const line = (over: Partial<TranscriptLine> = {}): TranscriptLine => ({
  speaker: 'them',
  text: 'hello',
  t: 1,
  name: 'Speaker 2',
  ...over
})
const chip = (l: TranscriptLine, getScope: () => SpeakerScope | null = () => SCOPE) =>
  mountComponent(SpeakerChip, { line: l, getScope, onRenamed: vi.fn(), youLabel: 'Tony' })

describe('the speaker chip', () => {
  it('shows a guessed label with its suffix as a button with the tooltip copy', () => {
    const m = chip(line({ unsure: true }))
    const button = one(m, (e) => e.type === 'button', 'chip button')
    expect(button.props.title).toBe(SPEAKER_COPY.chipTooltip)
    expect(m.text()).toBe('Speaker 2 (not sure)')
  })

  it('shows a confident label without the suffix', () => {
    expect(chip(line()).text()).toBe('Speaker 2')
  })

  it('shows a person name as a button too', () => {
    const m = chip(line({ name: 'Jane Doe' }))
    expect(one(m, (e) => e.type === 'button', 'chip button').props.title).toBe(SPEAKER_COPY.chipTooltip)
  })

  it('offers the owner line as a button for Not me, and leaves a line with no voice name as plain text', () => {
    const you = chip(line({ speaker: 'you', name: undefined }))
    expect(one(you, (e) => e.type === 'button', 'chip button').props.title).toBe(SPEAKER_COPY.ownerChipTooltip)
    expect(you.text()).toBe('Tony')
    const unnamed = chip(line({ name: undefined }))
    expect(unnamed.byType('button')).toHaveLength(0)
    expect(unnamed.text()).toBe('Them')
    expect(chip(line({ name: 'Overlapping speakers' })).byType('button')).toHaveLength(0)
  })

  it('opens the popover for the scope it was given and closes it again', async () => {
    const m = chip(line())
    one(m, (e) => e.type === 'button', 'chip button').props.onClick()
    await m.settle()
    const popover = m.byType(SpeakerRenamePopover)
    expect(popover).toHaveLength(1)
    expect(popover[0].props.scope).toEqual(SCOPE)
    expect(popover[0].props.from).toBe('Speaker 2')
    popover[0].props.onClose()
    await m.settle()
    expect(m.byType(SpeakerRenamePopover)).toHaveLength(0)
  })

  it('opens nothing when the line cannot be renamed from here', async () => {
    const m = chip(line(), () => null)
    one(m, (e) => e.type === 'button', 'chip button').props.onClick()
    await m.settle()
    expect(m.byType(SpeakerRenamePopover)).toHaveLength(0)
  })
})
