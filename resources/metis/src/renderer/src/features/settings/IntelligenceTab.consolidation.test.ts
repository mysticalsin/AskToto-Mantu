import { describe, expect, it } from 'vitest'
import { consolidationExtractDesc } from './IntelligenceTab'

describe('brain consolidation copy', () => {
  it('does not promise an extract when no AI is connected', () => {
    expect(consolidationExtractDesc({ enabled: true, maxPasses: 2, canExtract: false })).toBe(
      'No AI is connected, so an extract waits. Named slots stay 06:00, 12:00, and 18:00 local time.'
    )
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false })).toMatch(/an extract waits/)
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false })).not.toMatch(/as soon as it lands/)
  })

  it('keeps the schedule when an AI can extract', () => {
    expect(consolidationExtractDesc({ enabled: true, maxPasses: 2, canExtract: true })).toMatch(
      /Up to 2 extra consolidation passes/
    )
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: true })).toMatch(/as soon as it lands/)
  })
})
