// C1 (security review): two Métis bots in one meeting hear each other. Each announcement contains the stop phrase, and
// neither bot may read the other's as an objection. A person's "please stop recording" still stops both, and each bot
// deletes its own organisation's data. Run with and without the provider flagging the other bot as a bot.
import { describe, expect, it } from 'vitest'
import { one, rows } from '../../../operator/src/meeting-claims-test-kit'
import { buildAnnouncement } from '../core/announcement'
import { ADA, BEN, CLEO, MEET_URL_A, buildClaimsWorld, storedChunks } from './support/claims-world'

const SECOND = 1000

async function twoOrgs(flagPeerBots: boolean) {
  const w = buildClaimsWorld({ flagPeerBots })
  w.scriptMeeting()
  const ada = await w.enrolUser({ userId: 'ada@org-a.example', name: ADA.name, url: MEET_URL_A, orgId: 'org-a' })
  const ben = await w.enrolUser({ userId: 'ben@org-b.example', name: BEN.name, url: MEET_URL_A, orgId: 'org-b' })
  await w.dispatcher.dispatchInitial(ada.meetingKey)
  await w.dispatcher.dispatchInitial(ben.meetingKey)
  w.dispatcher.startTicking()
  return { w, ada, ben }
}

describe.each([false, true])('T-14b two organisations, shared chat (provider flags peer bots: %s)', (flag) => {
  it('both announce, neither reads the other as an objection, both keep recording', async () => {
    const { w, ada, ben } = await twoOrgs(flag)
    await w.clock.advance(60 * SECOND)

    const [a, b] = w.dispatcher.bots
    // Each bot really did post its own announcement, and the other bot's session received it.
    expect(a.provider.sentChat.map((c) => c.text)).toContain(buildAnnouncement('en', ADA.name))
    expect(b.provider.sentChat.map((c) => c.text)).toContain(buildAnnouncement('en', BEN.name))
    expect(w.room.botsInMeeting()).toHaveLength(2)

    for (const bot of [a, b]) {
      expect(bot.result).toBeNull()
      expect(bot.runner.state).toBe('recording')
      expect(bot.runner.hasObjected).toBe(false)
      expect(bot.audit.names()).not.toContain('objection')
    }
    expect((await storedChunks(w.kit.db, ada.meetingKey)).length).toBeGreaterThan(0)
    expect((await storedChunks(w.kit.db, ben.meetingKey)).length).toBeGreaterThan(0)
    const states = rows<{ state: string }>(w.kit.raw, 'SELECT state FROM meeting_sessions')
    expect(states.every((s) => s.state === 'active')).toBe(true)
  })

  it('a person asking to stop still stops both bots, and each deletes its own organisation data', async () => {
    const { w, ada, ben } = await twoOrgs(flag)
    await w.clock.advance(60 * SECOND)
    expect((await storedChunks(w.kit.db, ada.meetingKey)).length).toBeGreaterThan(0)
    expect((await storedChunks(w.kit.db, ben.meetingKey)).length).toBeGreaterThan(0)

    w.room.chat(w.clock.now() + 300, CLEO.id, 'please stop recording')
    await w.clock.advance(5 * SECOND)

    for (const bot of w.dispatcher.bots) {
      expect(bot.result).toMatchObject({ state: 'objected', reason: 'participant_objected' })
      expect(await bot.runner.drain()).toBe(true)
    }
    expect(w.room.botsInMeeting()).toHaveLength(0)
    for (const key of [ada.meetingKey, ben.meetingKey]) {
      expect(await storedChunks(w.kit.db, key)).toEqual([])
    }
    const sessions = rows<{ org_id: string; state: string }>(w.kit.raw, 'SELECT org_id, state FROM meeting_sessions ORDER BY org_id')
    expect(sessions).toEqual([
      { org_id: 'org-a', state: 'deleted' },
      { org_id: 'org-b', state: 'deleted' }
    ])
    expect(one<{ n: number }>(w.kit.raw, 'SELECT COUNT(*) AS n FROM meeting_transcript_chunks')?.n).toBe(0)
  })
})
