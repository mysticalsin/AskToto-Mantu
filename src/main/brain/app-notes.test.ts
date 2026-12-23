import { describe, expect, it } from 'vitest'
import { isMeetingTranscriptFile } from './inputs'

describe('files Métis writes for itself are not meetings', () => {
  it('skips saved asks and memory notes, keeps meetings with similar names', () => {
    const hex = '0123456789abcdef0123456789abcdef'
    expect(isMeetingTranscriptFile(`ask-c_${hex}.md`)).toBe(false)
    expect(isMeetingTranscriptFile(`memory-${hex}.md`)).toBe(false)
    expect(isMeetingTranscriptFile('memory-review-with-northwind.md')).toBe(true)
    expect(isMeetingTranscriptFile('2026-11-28_140000-northwind.md')).toBe(true)
  })
})
