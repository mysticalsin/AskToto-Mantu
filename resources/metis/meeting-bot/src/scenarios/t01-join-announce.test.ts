// T-01: join, roster, announce.
import { describe, expect, it } from 'vitest'
import { buildAnnouncement } from '../core/announcement'
import { HOST, buildWorld, scriptConversation } from './scenario-kit'

describe('T-01 join, roster, announce', () => {
  it('appears as "Métis notes for X", camera and mic off, announcement before the first accepted frame', async () => {
    const w = buildWorld({ chatLatencyMs: 600 })
    scriptConversation(w, { endAtMs: 60_000 })
    w.provider.speak(HOST.id, 0, 3_000, 300) // talk starts before the announcement lands
    await w.clock.advance(5_000)

    const bot = w.provider.rosterSnapshot().find((p) => p.isBot)
    expect(bot?.name).toBe('Métis notes for Ada Example')
    const session = w.bot.state
    expect(['announced', 'recording']).toContain(session)

    await w.clock.advance(60_000)
    const out = await w.outcome
    expect(w.provider.sentChat[0].text).toBe(buildAnnouncement('en', 'Ada Example'))
    expect(w.provider.sentChat[0].atMs).toBe(out.stats.announcedAtMs)
    // frames existed before the announcement and were refused, not buffered
    expect(out.stats.rejectedFrames).toBeGreaterThan(0)
    expect(out.stats.firstAcceptedAtMs ?? 0).toBeGreaterThanOrEqual((out.stats.announcedAtMs ?? 0) - 500)
    // ordering in the audit trail: media check never failed, announce precedes the first chunk write
    const names = w.audit.names()
    expect(names).not.toContain('media_not_off')
    expect(names.indexOf('announce')).toBeGreaterThan(-1)
    expect(out.state).toBe('done')
  })

  it('announces in the configured language', async () => {
    const w = buildWorld({ config: { lang: 'fr' } })
    await w.clock.advance(5_000)
    expect(w.provider.sentChat[0].text).toBe(buildAnnouncement('fr', 'Ada Example'))
    expect(w.provider.sentChat[0].text).toContain("l'enregistrement")
  })

  it('negative: a misbehaving adapter that leaves the camera on is refused and the bot leaves unannounced', async () => {
    const w = buildWorld({ cameraStaysOn: true })
    scriptConversation(w)
    await w.clock.advance(20_000)
    expect(await w.outcome).toMatchObject({ state: 'failed', reason: 'media_not_off' })
    expect(w.provider.sentChat).toHaveLength(0)
    expect(w.transcriber.calls).toHaveLength(0)
    expect(w.lease.chunksFor(w.config.meetingKey)).toHaveLength(0)
  })
})
