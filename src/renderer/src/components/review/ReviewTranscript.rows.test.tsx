/** A recap streaming above an open transcript must not rebuild the transcript rows. */
import type { ReactElement, ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'

const labels = vi.hoisted(() => [] as string[])
vi.mock('../SpeakerNameChoices', () => ({ SpeakerNameChoices: () => null, useStableSpeakerChoices: () => labels }))
vi.mock('../../lib/use-meeting-attendees', () => ({ useMeetingAttendeeNames: () => undefined }))

import { TranscriptDisclosure } from './ReviewTranscript'

const speechLines: TranscriptLine[] = [{ speaker: 'them', text: 'Acme ships Friday.', t: 1_700_000_000_000 }]

function rows(copied: boolean): ReactElement<Record<string, unknown>> {
  const tree = TranscriptDisclosure({
    speechLines,
    open: true,
    onOpenChange: () => {},
    copied,
    copyError: null,
    onCopy: () => {},
    divider: { index: 1, at: 1_700_000_060_000 }
  })
  let found: ReactElement<Record<string, unknown>> | undefined
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object') return
    const element = node as ReactElement<Record<string, unknown>>
    if ('speechLines' in element.props) found = element
    else walk(element.props.children as ReactNode)
  }
  walk(tree)
  if (!found) throw new Error('the transcript rows are not their own component')
  return found
}

describe('transcript rows', () => {
  it('are memoized and get identical props when only the rest of Review changes', () => {
    const before = rows(false)
    const after = rows(true)
    expect((before.type as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.memo'))
    expect(Object.keys(after.props)).toEqual(Object.keys(before.props))
    for (const key of Object.keys(before.props)) expect(after.props[key]).toBe(before.props[key])
  })
})
