// O4: content-free operational metrics through an injected port (no-op by default).
import { describe, expect, it } from 'vitest'
import { GUEST, HOST, buildWorld, scriptConversation } from '../scenarios/scenario-kit'
import { buildAnnouncement } from './announcement'
import { HEARTBEAT_MS } from './types'
import type { BotCounter, BotMetrics, BotTiming, MetricLabel } from './types'

class Recorder implements BotMetrics {
  readonly counts: { name: BotCounter; label?: MetricLabel }[] = []
  readonly timings: { name: BotTiming; ms: number }[] = []
  count(name: BotCounter, label?: MetricLabel): void {
    this.counts.push({ name, label })
  }
  timing(name: BotTiming, ms: number): void {
    this.timings.push({ name, ms })
  }
  names(): string[] {
    return this.counts.map((c) => c.name)
  }
}

describe('bot metrics', () => {
  it('the default port is a no-op: a bot without metrics runs normally', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 30_000 })
    await w.clock.advance(40_000)
    expect((await w.outcome).state).toBe('done')
  })

  it('records join latency', async () => {
    const m = new Recorder()
    const w = buildWorld({ metrics: m, lobby: { mode: 'admit', delayMs: 2_500 } })
    scriptConversation(w, { endAtMs: 30_000 })
    await w.clock.advance(40_000)
    expect(m.timings).toEqual([{ name: 'join_latency_ms', ms: 2_500 }])
  })

  it('counts heartbeat misses, a pause and the failover when the lease is re-acquired', async () => {
    const m = new Recorder()
    const w = buildWorld({ metrics: m })
    scriptConversation(w)
    await w.clock.advance(12_000)
    w.lease.partition(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 3)
    w.lease.heal(w.config.claimId)
    await w.clock.advance(HEARTBEAT_MS * 2)
    expect(m.names()).toEqual(expect.arrayContaining(['heartbeat_missed', 'recording_paused', 'failover']))
    expect(m.counts.find((c) => c.name === 'heartbeat_missed')?.label).toBe('unavailable')
  })

  it('counts a takeover when the first acquire already returns a later epoch', async () => {
    const m = new Recorder()
    const w = buildWorld({
      metrics: m,
      prepare: (p) => {
        p.lease.session(p.config.meetingKey).epoch = 1
      }
    })
    scriptConversation(w, { endAtMs: 30_000 })
    await w.clock.advance(40_000)
    expect(m.names()).toContain('failover')
  })

  it('counts an objection and its delivery', async () => {
    const m = new Recorder()
    const w = buildWorld({ metrics: m })
    scriptConversation(w)
    w.provider.chat(17_300, GUEST.id, 'please stop recording')
    await w.clock.advance(20_000)
    await w.bot.drain()
    expect(m.counts).toEqual([
      { name: 'objection', label: 'chat' },
      { name: 'objection_delivered', label: undefined }
    ])
  })

  it('carries no names, ids, keys, urls or chat text: only the closed vocabulary and numbers', async () => {
    const m = new Recorder()
    const w = buildWorld({ metrics: m })
    scriptConversation(w)
    w.lease.objectionDown = true
    w.provider.chat(17_300, GUEST.id, 'Ada Example says: please stop recording')
    await w.clock.advance(120_000)
    w.lease.objectionDown = false
    await w.clock.advance(60_000)
    await w.bot.drain()
    expect(m.names()).toContain('objection_retry')

    const blob = JSON.stringify({ counts: m.counts, timings: m.timings })
    for (const secret of [HOST.name, GUEST.name, 'stop recording', w.config.meetingKey, w.config.claimId, w.config.joinUrl, buildAnnouncement('en', HOST.name), 'example']) {
      expect(blob).not.toContain(secret)
    }
    const vocabulary = new Set(['failover', 'heartbeat_missed', 'recording_paused', 'objection', 'objection_retry', 'objection_delivered', 'objection_undeliverable'])
    const labels = new Set([undefined, 'chat', 'removed_by_host', 'unavailable', 'fenced', 'refused'])
    expect(m.counts.every((c) => vocabulary.has(c.name) && labels.has(c.label))).toBe(true)
    expect(m.timings.every((t) => t.name === 'join_latency_ms' && Number.isFinite(t.ms))).toBe(true)
  })
})

