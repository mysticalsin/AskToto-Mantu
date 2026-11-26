// End to end, owner decisions of 2026-10-26 09:05. T-13: one person on two Macs is one claim and one bot. T-14: one bot
// per organisation, so two orgs in one meeting get two bots, two transcripts and two sets of recipients.
import { describe, expect, it } from 'vitest'
import { one, rows } from '../../../operator/src/meeting-claims-test-kit'
import { ADA, BEN, MEET_URL_A, buildClaimsWorld, storedChunks } from './support/claims-world'

const SECOND = 1000

describe('T-13 e2e: one person on two Macs', () => {
  it('registering twice from two devices keeps one claim and exactly one bot', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const first = await w.enrolUser({ userId: 'ada@example.test', name: ADA.name, url: MEET_URL_A })
    await w.clock.advance(2 * SECOND)
    const second = await w.enrolUser({ userId: 'ada@example.test', name: ADA.name, url: MEET_URL_A })
    expect(second.claimId).toBe(first.claimId)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_claims')).toHaveLength(1)
    await w.dispatcher.dispatchInitial(first.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(60 * SECOND)
    expect(w.room.botsInMeeting()).toHaveLength(1)
    expect(w.dispatcher.bots).toHaveLength(1)
    await Promise.all(w.desktops.map((d) => d.poll()))
    // Both Macs poll the same claim and read the same answer.
    expect(first.desktop.last).toEqual(second.desktop.last)
    expect(first.desktop.last).toMatchObject({ role: 'active', notesBy: 'Ada Example' })
  })
})

describe('T-14 e2e: one bot per organisation', () => {
  it('two orgs in one meeting: two winners, two bots in the roster, separate transcripts, nothing crossing', async () => {
    const w = buildClaimsWorld()
    w.scriptMeeting()
    const ada = await w.enrolUser({ userId: 'ada@org-a.example', name: ADA.name, url: MEET_URL_A, orgId: 'org-a' })
    await w.clock.advance(SECOND)
    const adam = await w.enrolUser({ userId: 'adam@org-a.example', name: 'Adam Example', url: MEET_URL_A, orgId: 'org-a' })
    const ben = await w.enrolUser({ userId: 'ben@org-b.example', name: BEN.name, url: MEET_URL_A, orgId: 'org-b' })
    expect(ben.meetingKey).not.toBe(ada.meetingKey)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_sessions')).toHaveLength(2)

    await w.dispatcher.dispatchInitial(ada.meetingKey)
    await w.dispatcher.dispatchInitial(ben.meetingKey)
    w.dispatcher.startTicking()
    await w.clock.advance(60 * SECOND)

    // Two bots, one per org; org A's second person did not get one.
    expect(w.room.botsInMeeting()).toHaveLength(2)
    expect(w.dispatcher.bots.map((b) => b.claimId).sort()).toEqual([ada.claimId, ben.claimId].sort())
    const names = w.room.botsInMeeting().map((b) => b.rosterSnapshot().find((p) => p.isBot)?.name).sort()
    expect(names).toEqual(['Métis notes for Ada Example', `Métis notes for ${BEN.name}`].sort())

    await Promise.all(w.desktops.map((d) => d.poll()))
    expect(ada.desktop.last).toMatchObject({ role: 'active', notesBy: 'Ada Example' })
    expect(adam.desktop.last).toMatchObject({ role: 'standby', notesBy: 'Ada Example' })
    expect(ben.desktop.last).toMatchObject({ role: 'active', notesBy: BEN.name })

    // Each org's transcript lives only under its own session; each session has its own first epoch.
    const a = await storedChunks(w.kit.db, ada.meetingKey)
    const b = await storedChunks(w.kit.db, ben.meetingKey)
    expect(a.length).toBeGreaterThan(0)
    expect(b.length).toBeGreaterThan(0)
    expect(new Set(a.map((c) => c.epoch))).toEqual(new Set([1]))
    expect(new Set(b.map((c) => c.epoch))).toEqual(new Set([1]))
    const sessions = rows<{ org_id: string; active_claim_id: string; lease_epoch: number }>(
      w.kit.raw,
      'SELECT org_id, active_claim_id, lease_epoch FROM meeting_sessions ORDER BY org_id'
    )
    expect(sessions).toEqual([
      { org_id: 'org-a', active_claim_id: ada.claimId, lease_epoch: 1 },
      { org_id: 'org-b', active_claim_id: ben.claimId, lease_epoch: 1 }
    ])
    expect(one<{ n: number }>(w.kit.raw, "SELECT COUNT(*) AS n FROM meeting_transcript_chunks WHERE org_id = 'org-b'")?.n).toBe(b.length)
  })
})
