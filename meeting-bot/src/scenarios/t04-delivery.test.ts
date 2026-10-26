// T-04: delivery. One vault package per enrolled recipient, email only to enrolled addresses, nothing for others.
import { describe, expect, it } from 'vitest'
import { buildDeliveryPackages } from '../pipeline/delivery'
import type { Recipient } from '../pipeline/delivery'
import { summarize } from './pipeline-kit'
import { buildWorld, scriptConversation } from './scenario-kit'

describe('T-04 delivery', () => {
  it('delivers to enrolled recipients only and never leaks private context', async () => {
    const w = buildWorld()
    scriptConversation(w, { endAtMs: 60_000 })
    w.provider.participantJoins(0, { id: 'p-cleo', name: 'Cleo Demo' }) // in the meeting, never enrolled
    await w.clock.advance(70_000)
    await w.outcome
    const r = await summarize(w)

    const recipients: Recipient[] = [
      { userId: 'u-ada', enrolled: true, delivery: 'vault', privateContext: 'PRIVATE: Ada salary notes' },
      { userId: 'u-ben', enrolled: true, delivery: 'email', email: 'ben@example.test' },
      { userId: 'u-dee', enrolled: true, delivery: 'both', email: 'dee@example.test' },
      { userId: 'u-cleo', enrolled: false, delivery: 'both', email: 'cleo@example.test' },
      { userId: 'u-eli', enrolled: true, delivery: 'none', email: 'eli@example.test' }
    ]
    const pk = buildDeliveryPackages({
      meetingKey: w.config.meetingKey,
      title: 'Launch sync',
      notes: r.notes,
      markdown: r.markdown,
      recipients
    })

    expect(pk.filter((p) => p.channel === 'vault').map((p) => p.userId)).toEqual(['u-ada', 'u-dee'])
    expect(pk.filter((p) => p.channel === 'email').map((p) => p.to)).toEqual([
      'ben@example.test',
      'dee@example.test'
    ])
    expect(pk.some((p) => p.userId === 'u-cleo' || p.userId === 'u-eli')).toBe(false)
    const blob = JSON.stringify(pk)
    expect(blob).not.toContain('cleo@example.test')
    expect(blob).not.toContain('PRIVATE')
    for (const p of pk) expect(p.body.markdown).toContain('## Action items')
  })

  it('delivers nothing for a meeting that was objected to', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(14_000, 'p-ben', 'stop recording')
    await w.clock.advance(30_000)
    await w.outcome
    const r = await summarize(w)
    expect(r.segments).toEqual([])
  })
})
