import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { SpeakerChip } from '../speaker/SpeakerChip'
import { TranscriptDisclosure } from './ReviewTranscript'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const lines: TranscriptLine[] = [
  { speaker: 'you', text: 'Hello.', t: 1 },
  { speaker: 'them', text: 'Hi there.', t: 2, name: 'Speaker 2', unsure: true },
  { speaker: 'them', text: 'And me.', t: 3, name: 'Speaker 1' },
  { speaker: 'them', text: 'Again.', t: 4, name: 'Speaker 2' }
]
const noop = (): void => undefined
const props = { speechLines: lines, open: true, onOpenChange: noop, copied: false, copyError: null, onCopy: noop }

describe('speaker labels in the Review transcript', () => {
  it('lets a saved meeting rename a speaker from the label, in the saved scope', () => {
    const m = mountComponent(TranscriptDisclosure, { ...props, savedFile: '2026-11-01-sync.md' })
    const chips = m.byType(SpeakerChip)
    expect(chips).toHaveLength(4)
    expect(chips[1].props.getScope()).toEqual({ kind: 'saved', file: '2026-11-01-sync.md' })
  })

  it('leaves the labels as plain text for a meeting that is not saved yet', () => {
    const m = mountComponent(TranscriptDisclosure, { ...props, savedFile: null })
    for (const chip of m.byType(SpeakerChip)) expect(chip.props.getScope).toBeUndefined()
  })

  it('shows the new name on every line of that speaker after a rename, and clears the guess mark', async () => {
    const m = mountComponent(TranscriptDisclosure, { ...props, savedFile: '2026-11-01-sync.md' })
    m.byType(SpeakerChip)[1].props.onRenamed({ from: 'Speaker 2', to: 'Jane Doe' })
    await m.settle()
    const shown = m.byType(SpeakerChip).map((chip) => [chip.props.line.name, chip.props.line.unsure])
    expect(shown).toEqual([
      [undefined, undefined],
      ['Jane Doe', undefined],
      ['Speaker 1', undefined],
      ['Jane Doe', undefined]
    ])
    expect(lines[1].name).toBe('Speaker 2') // the lines Review passed in are not changed
  })

  it('applies a second rename on top of the first', async () => {
    const m = mountComponent(TranscriptDisclosure, { ...props, savedFile: '2026-11-01-sync.md' })
    m.byType(SpeakerChip)[1].props.onRenamed({ from: 'Speaker 2', to: 'Jane Doe' })
    await m.settle()
    m.byType(SpeakerChip)[1].props.onRenamed({ from: 'Jane Doe', to: 'Janet Doe' })
    await m.settle()
    expect(m.byType(SpeakerChip).map((chip) => chip.props.line.name)).toEqual([
      undefined,
      'Janet Doe',
      'Speaker 1',
      'Janet Doe'
    ])
  })
})
