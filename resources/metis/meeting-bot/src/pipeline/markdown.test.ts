import { describe, expect, it } from 'vitest'
import { exportMarkdown, mmss, utcHHMM } from './markdown'
import { computeMetrics } from './metrics'

const segments = [
  { seq: 1, speaker: 'Ben Sample', startMs: 1_000_000 + 65_000, endMs: 1_000_000 + 70_000, text: 'Reply | with pipe' },
  { seq: 0, speaker: 'Ada Example', startMs: 1_000_000, endMs: 1_000_000 + 5_000, text: 'Hello team?' }
]

describe('markdown export', () => {
  it('formats times', () => {
    expect(mmss(65_000)).toBe('01:05')
    expect(mmss(-5)).toBe('00:00')
    expect(utcHHMM(Date.UTC(2026, 0, 1, 9, 5))).toBe('09:05')
  })

  it('includes notes, metrics, gaps and an ordered transcript', () => {
    const md = exportMarkdown({
      title: 'Launch sync',
      startedAt: 1_000_000,
      notes: {
        overview: 'Short.',
        keyPoints: [{ topic: 'Plan', speaker: 'Ada Example', text: 'Agreed' }],
        actionItems: [
          { text: 'Do thing', owner: 'Ben Sample' },
          { text: 'Orphan', owner: null }
        ]
      },
      segments,
      gaps: [
        { fromAt: Date.UTC(2026, 0, 1, 10, 0), toAt: Date.UTC(2026, 0, 1, 10, 1), reason: 'failover' },
        { fromAt: Date.UTC(2026, 0, 1, 10, 30), toAt: null, reason: 'failover' }
      ],
      metrics: computeMetrics(segments)
    })
    expect(md).toContain('# Launch sync')
    expect(md).toContain('## Overview\n\nShort.')
    expect(md).toContain('- **Plan** (Ada Example): Agreed')
    expect(md).toContain('- [ ] Do thing (owner: Ben Sample)')
    expect(md).toContain('- [ ] Orphan (owner: Unassigned)')
    expect(md).toContain('| Speaker | Talk ratio | Pace (wpm) | Questions |')
    expect(md).toContain('| Ada Example | 50.0% |')
    expect(md).toContain('- Longest monologue: ')
    expect(md).toContain('Notes paused 10:00–10:01 (Métis reconnected)')
    expect(md).toContain('Notes paused from 10:30 (Métis did not reconnect)')
    expect(md.indexOf('[00:00] Ada Example')).toBeLessThan(md.indexOf('[01:05] Ben Sample'))
    expect(md).toContain('**[00:00] Ada Example:** Hello team?')
    expect(md.endsWith('\n')).toBe(true)
  })

  it('escapes pipes in table cells and renders empty states', () => {
    const md = exportMarkdown({
      title: 'Empty',
      startedAt: 0,
      notes: { overview: '', keyPoints: [], actionItems: [] },
      segments: [{ seq: 0, speaker: 'A|B', startMs: 0, endMs: 1000, text: 'x' }],
      gaps: [],
      metrics: computeMetrics([{ seq: 0, speaker: 'A|B', startMs: 0, endMs: 1000, text: 'x' }])
    })
    expect(md).toContain('| A\\|B |')
    expect(md).toContain('_No overview._')
    expect(md).toContain('_No gaps._')
    expect(exportMarkdown({ title: 't', startedAt: 0, notes: { overview: 'o', keyPoints: [], actionItems: [] }, segments: [], gaps: [], metrics: computeMetrics([]) })).toContain('_Empty._')
  })
})
