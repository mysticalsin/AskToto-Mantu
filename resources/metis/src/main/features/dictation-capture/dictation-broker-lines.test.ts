import { describe, expect, it } from 'vitest'
import {
  createDictationBrokerLines,
  dictationBrokerLine,
  noteDictationBrokerTranscript
} from './dictation-broker-lines'

describe('dictation broker line', () => {
  it('shows a partial immediately and replaces it with the next revision', () => {
    const state = createDictationBrokerLines()
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 1, text: 'hel', final: false })
    expect(dictationBrokerLine(state)).toBe('hel')
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 2, text: 'hello', final: false })
    expect(dictationBrokerLine(state)).toBe('hello')
  })

  it('commits a final segment and keeps a later partial on the same line', () => {
    const state = createDictationBrokerLines()
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 1, text: 'hello', final: true })
    expect(noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 2, text: 'hello there', final: false })).toBe(
      false
    )
    noteDictationBrokerTranscript(state, { segmentIndex: 2, revision: 1, text: 'there', final: false })
    expect(dictationBrokerLine(state)).toBe('hello there')
    noteDictationBrokerTranscript(state, { segmentIndex: 2, revision: 2, text: 'there now', final: true })
    expect(dictationBrokerLine(state)).toBe('hello there now')
  })

  it('drops a stale revision and collapses whitespace into one line', () => {
    const state = createDictationBrokerLines()
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 2, text: 'second', final: false })
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 1, text: 'first', final: false })
    noteDictationBrokerTranscript(state, { segmentIndex: 1, revision: 3, text: '  send   the\nreport  ', final: true })
    expect(dictationBrokerLine(state)).toBe('send the report')
  })
})
