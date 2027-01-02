import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { mountComponent } from '../test-helpers/hook-runtime'
import { Copilot } from './Copilot'
import { TranscriptDisclosure } from './review/ReviewTranscript'
import { SpeakerNameChoices, uniqueSpeakerChoiceLabels, useStableSpeakerChoices } from './SpeakerNameChoices'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../lib/live-translation', () => ({
  useLiveTranslation: () => ({ entries: new Map() }),
  translationFor: () => null
}))

const observed: Array<readonly string[]> = []

function Probe({ lines }: { lines: readonly Pick<TranscriptLine, 'name'>[] }): null {
  observed.push(useStableSpeakerChoices(lines))
  return null
}

describe('useStableSpeakerChoices and TranscriptParagraphRow memo stability', () => {
  it('extracts deduplicated non-anonymous person names in appearance order', () => {
    const lines: Array<Pick<TranscriptLine, 'name'>> = [
      { name: 'Speaker 1' },
      { name: 'You' },
      { name: 'Alice Martin' },
      { name: 'Unknown speaker' },
      { name: 'alice martin' },
      { name: 'Bob Chen' },
      { name: undefined }
    ]
    expect(uniqueSpeakerChoiceLabels(lines)).toEqual(['Alice Martin', 'Bob Chen'])
  })

  it('keeps the same array reference across new transcript lines when no new person name appears', () => {
    observed.length = 0
    const initial: Array<Pick<TranscriptLine, 'name'>> = [
      { name: 'Alice Martin' },
      { name: 'Speaker 1' },
      { name: 'Bob Chen' }
    ]
    const mounted = mountComponent(Probe as never, { lines: initial } as never)
    const firstRef = observed.at(-1)
    expect(firstRef).toEqual(['Alice Martin', 'Bob Chen'])

    const nextSame = [...initial, { name: 'Alice Martin' }, { name: 'Speaker 2' }, { name: 'Unknown speaker' }]
    mounted.update({ lines: nextSame })
    expect(observed.at(-1)).toBe(firstRef)

    const nextNewPerson = [...nextSame, { name: 'Clara Diaz' }]
    mounted.update({ lines: nextNewPerson })
    const thirdRef = observed.at(-1)
    expect(thirdRef).not.toBe(firstRef)
    expect(thirdRef).toEqual(['Alice Martin', 'Bob Chen', 'Clara Diaz'])

    mounted.update({ lines: [...nextNewPerson, { name: 'Clara Diaz' }] })
    expect(observed.at(-1)).toBe(thirdRef)
  })

  it('LISTEN-AC-28 preserves choiceLabels reference on Copilot TranscriptParagraphRow elements and updates youLabel', () => {
    const CopilotFn = (Copilot as unknown as { type: (p: Record<string, unknown>) => unknown }).type
    const initial: TranscriptLine[] = [
      { speaker: 'you', text: 'Opening check.', t: 1_000 },
      { speaker: 'them', name: 'Alice Martin', text: 'First remote line.', t: 2_000 }
    ]
    const mounted = mountComponent(CopilotFn as never, {
      lines: initial,
      suggestion: null,
      mode: 'general',
      listening: true,
      loading: false,
      loadingPct: null,
      error: null,
      showTranscript: true,
      youLabel: 'Tony',
      onEnd: () => undefined
    })
    const rowsBefore = mounted.all().filter((el) => 'choiceLabels' in el.props)
    expect(rowsBefore).toHaveLength(2)
    const firstChoiceRef = rowsBefore[0].props.choiceLabels
    expect(firstChoiceRef).toEqual(['Alice Martin'])
    expect(rowsBefore[0].props.youLabel).toBe('Tony')

    const nextLines: TranscriptLine[] = [
      ...initial,
      { speaker: 'them', name: 'Alice Martin', text: 'Follow up from same speaker.', t: 3_000 }
    ]
    mounted.update({ lines: nextLines })
    const rowsAfter = mounted.all().filter((el) => 'choiceLabels' in el.props)
    // The follow-up joins Alice's paragraph (same speaker and name, 1 s apart), so rows stay at two.
    expect(rowsAfter).toHaveLength(2)
    expect((rowsAfter[1].props.lines as TranscriptLine[]).map((l) => l.text)).toEqual([
      'First remote line.',
      'Follow up from same speaker.'
    ])
    expect(rowsAfter[0].props.choiceLabels).toBe(firstChoiceRef)
    expect(rowsAfter[1].props.choiceLabels).toBe(firstChoiceRef)

    mounted.update({ youLabel: 'Alex' })
    const rowsRenamed = mounted.all().filter((el) => 'choiceLabels' in el.props)
    expect(rowsRenamed[0].props.youLabel).toBe('Alex')
    mounted.unmount()
  })

  it('passes stable deduplicated speaker choices to ReviewTranscript rows', () => {
    const initial: TranscriptLine[] = [
      { speaker: 'them', name: 'Speaker 1', text: 'One.', t: 1_000 },
      { speaker: 'them', name: 'Alice Martin', text: 'Two.', t: 2_000 },
      { speaker: 'them', name: 'Alice Martin', text: 'Three.', t: 3_000 }
    ]
    const mounted = mountComponent(TranscriptDisclosure as never, {
      speechLines: initial,
      open: true,
      onOpenChange: () => undefined,
      copied: false,
      copyError: null,
      onCopy: () => undefined
    })
    // The rows are one memoized component, so they are mounted on their own with the props they were handed.
    const choices = (): ReturnType<typeof mounted.byType> => {
      const [rows] = mounted.all().filter((el) => 'choiceLabels' in el.props)
      return mountComponent((rows.type as unknown as { type: never }).type, rows.props as never).byType(
        SpeakerNameChoices
      )
    }
    const choicesBefore = choices()
    expect(choicesBefore).toHaveLength(3)
    const firstLabels = choicesBefore[0].props.labels
    expect(firstLabels).toEqual(['Alice Martin'])

    mounted.update({
      speechLines: [...initial, { speaker: 'them', name: 'Speaker 2', text: 'Four.', t: 4_000 }]
    })
    const choicesAfter = choices()
    expect(choicesAfter).toHaveLength(4)
    expect(choicesAfter[0].props.labels).toBe(firstLabels)
    mounted.unmount()
  })
})
