// T-03: summary + export. Three parts, action-item owners are roster names, markdown carries metrics and gaps.
import { describe, expect, it } from 'vitest'
import { HEARTBEAT_MS } from '../core/types'
import { summarize } from './pipeline-kit'
import { GUEST, HOST, buildWorld, scriptConversation } from './scenario-kit'

describe('T-03 summary and export', () => {
  it('builds overview, key points and owned action items from the transcript', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 60_000 })
    await w.clock.advance(70_000)
    await w.outcome
    const r = await summarize(w)

    expect(r.notes.overview).toMatch(/^10 segments from 2 speakers/)
    expect(r.notes.keyPoints.map((k) => k.speaker).sort()).toEqual([HOST.name, GUEST.name])
    expect(r.notes.actionItems.length).toBeGreaterThanOrEqual(2)
    const rosterNames = r.roster.filter((p) => !p.isBot).map((p) => p.name)
    for (const a of r.notes.actionItems) expect(rosterNames).toContain(a.owner)
    expect(r.notes.actionItems.map((a) => a.owner)).toEqual(expect.arrayContaining([GUEST.name]))

    expect(r.metrics.speakers.map((s) => s.speaker)).toEqual([HOST.name, GUEST.name])
    expect(r.metrics.speakers[0].talkRatio).toBeCloseTo(0.6, 2)
    expect(r.metrics.questions).toBeGreaterThanOrEqual(1)
    expect(r.metrics.longestMonologue?.speaker).toBe(HOST.name)

    expect(r.markdown).toContain('## Overview')
    expect(r.markdown).toContain('## Key points')
    expect(r.markdown).toContain('## Action items')
    expect(r.markdown).toContain('## Metrics')
    expect(r.markdown).toContain('| Ada Example | 60.0% |')
    expect(r.markdown).toContain('## Transcript')
    expect(r.markdown).toContain('**[00:03] Ada Example:** Welcome everyone')
  })

  it('records a failover gap in the notes after a partition', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 100_000 })
    await w.clock.advance(12_000)
    w.lease.partition(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 2 + 1_000)
    w.lease.expire(w.config.meetingKey) // Operator notices the lapsed lease and opens a gap
    w.lease.heal(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS + 1_000) // bot re-acquires (epoch 2) and closes the gap
    await w.clock.advance(80_000)
    expect((await w.outcome).state).toBe('done')

    const gaps = w.lease.session(w.config.meetingKey).gaps
    expect(gaps).toHaveLength(1)
    expect(gaps[0].toAt).not.toBeNull()
    const r = await summarize(w, gaps.map((g) => ({ ...g, fromAt: 9 * 3_600_000 + g.fromAt, toAt: g.toAt === null ? null : 9 * 3_600_000 + g.toAt })))
    expect(r.markdown).toContain('(Métis reconnected)')
    expect(r.markdown).toMatch(/Notes paused 09:0\d–09:0\d/)
    const epochs = new Set(w.lease.session(w.config.meetingKey).chunks.map((c) => c.epoch))
    expect(epochs).toEqual(new Set([1, 2]))
  })
})
