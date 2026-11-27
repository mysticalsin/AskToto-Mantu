/**
 * The running dictation line. Partials replace themselves. A final segment stays.
 * The committed line is that same text, one line, so a release types what was just shown.
 */
export interface DictationBrokerSegment {
  readonly revision: number
  readonly text: string
  readonly final: boolean
}

export interface DictationBrokerLineState {
  readonly segments: Map<number, DictationBrokerSegment>
}

export function createDictationBrokerLines(): DictationBrokerLineState {
  return { segments: new Map() }
}

export function noteDictationBrokerTranscript(
  state: DictationBrokerLineState,
  event: { segmentIndex: number; revision: number; text: string; final: boolean }
): boolean {
  if (!Number.isInteger(event.segmentIndex) || event.segmentIndex < 1) return false
  if (!Number.isInteger(event.revision) || event.revision < 1) return false
  const previous = state.segments.get(event.segmentIndex)
  if (previous?.final) return false
  if (previous && event.revision <= previous.revision) return false
  const text = event.text.replace(/\s+/g, ' ').trim()
  state.segments.set(event.segmentIndex, { revision: event.revision, text, final: event.final === true })
  return true
}

/** Segments in order, partials included, collapsed to one line. */
export function dictationBrokerLine(state: DictationBrokerLineState): string {
  const indexes = [...state.segments.keys()].sort((left, right) => left - right)
  const parts: string[] = []
  for (const index of indexes) {
    const text = state.segments.get(index)?.text ?? ''
    if (text) parts.push(text)
  }
  return parts.join(' ')
}
