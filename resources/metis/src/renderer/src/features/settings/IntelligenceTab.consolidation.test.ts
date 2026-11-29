import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { consolidationExtractDesc, indexScheduleLabel } from './IntelligenceTab'

describe('brain consolidation copy', () => {
  it('does not promise an extract when no AI is connected', () => {
    expect(consolidationExtractDesc({ enabled: true, maxPasses: 2, canExtract: false })).toBe(
      'No AI is connected, so an extract waits. Named slots stay 06:00, 12:00, and 18:00 local time.'
    )
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false })).toMatch(/an extract waits/)
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false })).not.toMatch(/as soon as it lands/)
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false, noAudio: true })).toBe(
      'No microphone or speaker was found, so there is no meeting to save. The 06:00 / 12:00 / 18:00 check has nothing to read.'
    )
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false, noAudio: true })).not.toMatch(
      /Meetings still save/
    )
    expect(indexScheduleLabel(true)).toBe('Index times')
    expect(indexScheduleLabel(null)).toBe('Index times')
    expect(indexScheduleLabel(false)).toBe('Index runs')
    expect(
      consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: false, noAudio: null })
    ).toBe('Checking whether a microphone or speaker is connected.')
  })

  it('keeps the schedule when an AI can extract', () => {
    expect(consolidationExtractDesc({ enabled: true, maxPasses: 2, canExtract: true })).toMatch(
      /Up to 2 extra consolidation passes/
    )
    expect(consolidationExtractDesc({ enabled: false, maxPasses: 2, canExtract: true })).toMatch(/as soon as it lands/)
  })

  it('shows the waiting sentence on the page when an extract cannot run', () => {
    const src = readFileSync(new URL('./IntelligenceTab.tsx', import.meta.url), 'utf8')
    const start = src.indexOf('label="Extra batch extracts between slots"')
    const row = src.slice(start, start + 1400)
    expect(row).toContain('enabled: false')
    expect(row).toContain('<p className="m-0 mt-1 text-[11px] leading-snug')
  })
})
