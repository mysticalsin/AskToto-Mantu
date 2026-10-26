// T-04 (routes): delivery end to end through the real Operator Worker entry. Two enrolled participants (Ada: vault,
// Ben: vault and email) and one participant who never enrolled (Cleo). The bot pod side drives /v1/meeting-bot/*,
// each seat pulls through /v1/meetings/package*. Operator and notes come from the fake meeting pipeline.
import { describe, expect, it } from 'vitest'
import { ROUTE_NOW, addSeat, botRequest, enableOrgSwitch, routeWorld, seatRequest } from '../../../operator/src/meeting-routes-test-kit'
import type { MeetingPackage } from '../../../src/shared/meeting-participant/package'
import { summarize } from './pipeline-kit'
import { buildWorld, scriptConversation, SCRIPT } from './scenario-kit'

const ADA_DEVICE = 'device-ada-example-0001'
const BEN_DEVICE = 'device-ben-example-0002'
const CLEO_DEVICE = 'device-cleo-example-0003'
const MEET = 'https://meet.google.com/abc-defg-hij'
const T = ROUTE_NOW
type Json = Record<string, any>
const body = async (r: Response): Promise<Json> => (await r.json()) as Json

async function run() {
  // The meeting: Ada hosts, Ben speaks, Cleo is in the call but never enrolled.
  const w = buildWorld({ script: { ...SCRIPT, 300: [...SCRIPT[300], 'ACTION: send the agenda'] } })
  scriptConversation(w, { endAtMs: 60_000 })
  w.provider.participantJoins(0, { id: 'p-cleo', name: 'Cleo Demo' })
  await w.clock.advance(70_000)
  await w.outcome
  const summary = await summarize(w)

  const op = routeWorld()
  await enableOrgSwitch(op)
  await addSeat(op, ADA_DEVICE, 'ada@example.test')
  await addSeat(op, BEN_DEVICE, 'ben@example.test')
  const intent = async (device: string, displayName: string, delivery: string, organizer: boolean, at: number) =>
    body(
      await seatRequest(
        op,
        'POST',
        '/v1/meetings/intent',
        device,
        { joinUrl: MEET, isOrganizer: organizer, optIn: true, delivery, displayName },
        at
      )
    )
  const ada = await intent(ADA_DEVICE, 'Ada Example', 'vault', true, T)
  const ben = await intent(BEN_DEVICE, 'Ben Sample', 'both', false, T + 1000)
  expect(ada.ok && ben.ok).toBe(true)

  // The bot pod works for Ada's claim (organiser wins), through the routes only.
  const acq = await body(await botRequest(op, 'acquire', ada.claimId, {}, T + 2000))
  expect(acq.ok).toBe(true)
  await botRequest(op, 'in-meeting', ada.claimId, { epoch: acq.epoch }, T + 3000)
  let seq = 0
  for (const s of summary.segments) {
    if (!s.text.trim()) continue
    const r = await botRequest(op, 'chunks', ada.claimId, { epoch: acq.epoch, seq: seq++, speaker: s.speaker, startMs: s.startMs, endMs: Math.max(s.startMs, s.endMs), text: s.text }, T + 4000)
    expect(r.status).toBe(200)
  }
  const left = await body(await botRequest(op, 'leave', ada.claimId, { epoch: acq.epoch, reason: 'meeting_ended' }, T + 100_000))
  expect(left).toMatchObject({ ok: true, ended: true, summaryReady: true })
  const posted = await botRequest(op, 'summary', ada.claimId, { epoch: acq.epoch, title: 'Launch sync', notes: summary.notes, markdown: summary.markdown }, T + 101_000)
  return { w, op, summary, ada, ben, posted }
}

const pull = async (op: Awaited<ReturnType<typeof run>>['op'], device: string, at = T + 200_000): Promise<MeetingPackage[]> => {
  const list = await body(await seatRequest(op, 'GET', '/v1/meetings/packages', device, undefined, at))
  const out: MeetingPackage[] = []
  for (const p of list.packages as { packageId: string }[]) {
    const got = await body(await seatRequest(op, 'GET', `/v1/meetings/package?id=${p.packageId}`, device, undefined, at))
    out.push(got.package as MeetingPackage)
  }
  return out
}

describe('T-04 delivery through the routes', () => {
  it('delivers one package per enrolled participant and nothing to the participant who never enrolled', async () => {
    const t = await run()
    expect(t.posted.status).toBe(200)
    expect(await body(t.posted)).toMatchObject({ ok: true, recipients: 2, queued: 3, email: { sent: 1, failed: 0 } })

    const ada = await pull(t.op, ADA_DEVICE)
    const ben = await pull(t.op, BEN_DEVICE)
    const cleo = await pull(t.op, CLEO_DEVICE)
    expect(ada).toHaveLength(1)
    expect(ben).toHaveLength(1)
    expect(cleo).toEqual([])

    // Per-person action items by name; shared notes the same for both; no private or foreign data.
    expect(ada[0].yourActionItems.map((a) => a.text)).toEqual(['send the agenda'])
    expect(ben[0].yourActionItems.map((a) => a.text).sort()).toEqual(['confirm the venue booking', 'prepare the launch checklist'])
    expect(ada[0].notes).toEqual(ben[0].notes)
    for (const p of [...ada, ...ben]) {
      expect(p.markdown).toContain('## Transcript')
      expect(p.markdown).toContain('## Metrics')
      expect(p.markdown).toContain('## Action items')
    }
    expect(JSON.stringify(ada)).not.toContain('ben@example.test')
    expect(JSON.stringify([...ada, ...ben])).not.toContain('cleo@example.test')

    // Email: Ben only, to his own verified address, with his own items first.
    expect(t.op.mailer.sent).toHaveLength(1)
    expect(t.op.mailer.sent[0].to).toBe('ben@example.test')
    expect(t.op.mailer.sent[0].text).toContain('## Your action items')
    expect(t.op.mailer.sent[0].text).toContain('- confirm the venue booking')
  })

  it('ack deletes the server copy and a repeat delivery does not bring the package back', async () => {
    const t = await run()
    const [pkg] = await pull(t.op, ADA_DEVICE)
    const ack = await body(await seatRequest(t.op, 'POST', '/v1/meetings/package/ack', ADA_DEVICE, { id: pkg.packageId }, T + 210_000))
    expect(ack).toEqual({ ok: true, alreadyAcked: false })
    expect(await pull(t.op, ADA_DEVICE, T + 220_000)).toEqual([])
    const again = await botRequest(t.op, 'summary', t.ada.claimId, { epoch: 1, title: 'Launch sync', notes: t.summary.notes, markdown: t.summary.markdown }, T + 230_000)
    expect(await body(again)).toMatchObject({ ok: true, queued: 0 })
    expect(await pull(t.op, ADA_DEVICE, T + 240_000)).toEqual([])
    // Ben never acked his: still there.
    expect(await pull(t.op, BEN_DEVICE, T + 240_000)).toHaveLength(1)
  })

  it('a stop-and-delete by an enrolled participant removes every package', async () => {
    const t = await run()
    const del = await seatRequest(t.op, 'POST', '/v1/meetings/objection', BEN_DEVICE, { claimId: t.ben.claimId }, T + 150_000)
    expect(del.status).toBe(200)
    expect(await pull(t.op, ADA_DEVICE, T + 160_000)).toEqual([])
    expect(await pull(t.op, BEN_DEVICE, T + 160_000)).toEqual([])
  })

  it('packages expire at retention', async () => {
    const t = await run()
    expect(await pull(t.op, ADA_DEVICE, T + 100_000 + 31 * 24 * 3600_000)).toEqual([])
  })
})
