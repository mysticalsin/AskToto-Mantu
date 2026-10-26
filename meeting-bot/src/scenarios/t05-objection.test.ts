// T-05: objection in chat, every language. T-06: host removes the bot.
import { describe, expect, it } from 'vitest'
import { BotRunner } from '../core/bot-runner'
import { GUEST, buildWorld, scriptConversation } from './scenario-kit'
import type { World } from './scenario-kit'

const PHRASES: [string, string][] = [
  ['en', 'Could you please stop recording?'],
  ['fr', "Arrête l'enregistrement, merci"],
  ['pt', 'Por favor, pare de gravar'],
  ['es', 'Deja de grabar por favor'],
  ['de', 'Bitte Aufnahme stoppen']
]

async function assertDeleted(w: World, kind: 'chat' | 'removed_by_host', reason: string): Promise<void> {
  const out = await w.outcome
  expect(out).toMatchObject({ state: 'objected', reason })
  const s = w.lease.session(w.config.meetingKey)
  expect(s.state).toBe('deleted')
  expect(s.objection).toBe(kind)
  expect(s.chunks).toEqual([]) // chunks deleted
  expect(s.auditEvents).toEqual(expect.arrayContaining(['objection', 'delete']))
  expect(w.audit.names()).toContain(kind === 'chat' ? 'objection' : 'removed_by_host')
  expect(w.provider.leaveReason).toBe(reason)

  // capture is dead: nothing more is accepted however long the meeting goes on
  const accepted = w.bot.snapshot.acceptedFrames
  await w.clock.advance(120_000)
  expect(w.bot.snapshot.acceptedFrames).toBe(accepted)
  expect(w.lease.session(w.config.meetingKey).chunks).toEqual([])

  // no takeover: a standby's acquire is refused, and so is a later intent
  expect(await w.lease.acquire({ meetingKey: w.config.meetingKey, claimId: 'standby' })).toEqual({
    ok: false,
    reason: 'objected'
  })
  const again = new BotRunner({
    clock: w.clock,
    scheduler: w.clock,
    lease: w.lease,
    adapter: w.provider,
    transcriber: w.transcriber,
    audit: w.audit,
    config: { ...w.config, claimId: 'claim-later' }
  })
  const p = again.run()
  await w.clock.advance(10)
  expect(await p).toMatchObject({ state: 'objected', reason: 'meeting_objected' })
}

describe.each(PHRASES)('T-05 objection in chat (%s)', (_lang, text) => {
  it('stops within one frame, drops buffers, deletes, refuses re-intent', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(17_300, GUEST.id, text)
    await w.clock.advance(20_000)
    const out = await w.outcome
    // the last frame the bot accepted was emitted at or before the objection (virtual time 17.3 s)
    expect(out.stats.droppedSamples).toBeGreaterThan(0)
    expect(w.transcriber.calls.every((c) => c.endMs <= 17_300 + 500)).toBe(true)
    await assertDeleted(w, 'chat', 'participant_objected')
  })
})

describe('T-05 objection edge cases', () => {
  it('objection before the first announcement stops the bot before it records anything', async () => {
    const w = buildWorld({ chatLatencyMs: 5_000 })
    scriptConversation(w)
    w.provider.chat(3_000, GUEST.id, 'stop recording')
    await w.clock.advance(20_000)
    const out = await w.outcome
    expect(out.state).toBe('objected')
    expect(out.stats.acceptedFrames).toBe(0)
    expect(w.lease.chunksFor(w.config.meetingKey)).toEqual([])
  })

  it('ordinary chat does not stop the bot', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(10_000, GUEST.id, 'Can you share the recording link afterwards?')
    await w.clock.advance(20_000)
    expect(w.bot.state).toBe('recording')
  })
})

describe('T-06 host removes the bot', () => {
  it('behaves exactly like an objection', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.removeBot(17_300)
    await w.clock.advance(20_000)
    expect((await w.outcome).stats.droppedSamples).toBeGreaterThan(0)
    await assertDeleted(w, 'removed_by_host', 'removed_by_host')
  })
})
