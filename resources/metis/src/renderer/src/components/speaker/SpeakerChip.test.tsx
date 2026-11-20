import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import type { SpeakerScope } from '@shared/speaker-identity-ipc'
import { mountComponent, type El } from '../../test-helpers/hook-runtime'
import { SPEAKER_COPY } from './speaker-copy'
import { isOwnerLine, isRenamableSpeaker, SpeakerChip } from './SpeakerChip'
import { SpeakerRenamePopover } from './SpeakerRenamePopover'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SCOPE: SpeakerScope = { kind: 'live', startedAt: 1_700_000_000_000 }

beforeEach(() => {
  vi.stubGlobal('window', {
    toto: {
      getSpeakerSuggestions: vi.fn(async () => ({ source: 'none', names: [] })),
      getSettings: vi.fn(async () => ({ speakerId: { enabled: true, saveVoiceprints: false } }))
    }
  })
})
afterEach(() => vi.unstubAllGlobals())

const mic = (over: Partial<TranscriptLine> = {}): TranscriptLine => ({ speaker: 'you', text: 'hello', t: 1, ...over })
const chip = (line: TranscriptLine, youLabel = 'Tony') =>
  mountComponent(SpeakerChip, { line, getScope: () => SCOPE, onRenamed: vi.fn(), onRelabel: vi.fn(), youLabel })
const button = (m: ReturnType<typeof chip>): El => {
  const found = m.all().filter((e) => e.type === 'button')
  expect(found, 'expected exactly one chip button').toHaveLength(1)
  return found[0] as El
}

describe('which lines are the owner', () => {
  it('is a mic line with no name or with the owner name', () => {
    expect(isOwnerLine({ speaker: 'you' }, 'Tony')).toBe(true)
    expect(isOwnerLine({ speaker: 'you', name: 'Tony' }, 'Tony')).toBe(true)
    expect(isOwnerLine({ speaker: 'you', name: 'Tony' }, 'Tony · Manager')).toBe(true)
    expect(isOwnerLine({ speaker: 'you', name: 'You' })).toBe(true)
    expect(isOwnerLine({ speaker: 'you', name: 'Speaker 2' }, 'Tony')).toBe(false)
    expect(isOwnerLine({ speaker: 'them', name: 'Speaker 2' }, 'Tony')).toBe(false)
    expect(isOwnerLine({ speaker: 'them' }, 'Tony')).toBe(false)
  })

  it('makes a mic line of a room voice renamable, and the owner line not', () => {
    expect(isRenamableSpeaker({ speaker: 'you', name: 'Speaker 2' }, 'Tony')).toBe(true)
    expect(isRenamableSpeaker({ speaker: 'you', name: 'Jane Doe' }, 'Tony')).toBe(true)
    expect(isRenamableSpeaker({ speaker: 'you' }, 'Tony')).toBe(false)
    expect(isRenamableSpeaker({ speaker: 'you', name: 'Tony' }, 'Tony')).toBe(false)
    expect(isRenamableSpeaker({ speaker: 'them', name: 'Speaker 2' })).toBe(true)
  })
})

describe('the speaker chip on mic lines', () => {
  it('room voice line is renamable; owner line offers Not me', async () => {
    const room = chip(mic({ name: 'Speaker 2' }))
    expect(button(room).props.title).toBe(SPEAKER_COPY.chipTooltip)
    button(room).props.onClick()
    await room.settle()
    const roomPopover = room.byType(SpeakerRenamePopover)
    expect(roomPopover).toHaveLength(1)
    expect(roomPopover[0].props).toMatchObject({ scope: SCOPE, from: 'Speaker 2', mic: true })
    expect(roomPopover[0].props.owner).toBeFalsy()

    const owner = chip(mic())
    expect(button(owner).props.title).toBe(SPEAKER_COPY.ownerChipTooltip)
    button(owner).props.onClick()
    await owner.settle()
    const ownerPopover = owner.byType(SpeakerRenamePopover)
    expect(ownerPopover).toHaveLength(1)
    expect(ownerPopover[0].props).toMatchObject({ scope: SCOPE, owner: true })
  })

  it('shows the owner line as the typed name, or You, and stays plain text where it cannot be changed', () => {
    expect(chip(mic()).text()).toBe('Tony')
    expect(chip(mic(), 'You').text()).toBe('You')
    const plain = mountComponent(SpeakerChip, { line: mic(), onRenamed: vi.fn(), youLabel: 'Tony' })
    expect(plain.byType('button')).toHaveLength(0)
    expect(plain.text()).toBe('Tony')
  })

  it('a them line keeps the rename popover with no This is me', async () => {
    const m = chip({ speaker: 'them', text: 'hi', t: 2, name: 'Speaker 1' })
    button(m).props.onClick()
    await m.settle()
    const popover = m.byType(SpeakerRenamePopover)[0]
    expect(popover.props.mic).toBeFalsy()
    expect(popover.props.owner).toBeFalsy()
  })
})
