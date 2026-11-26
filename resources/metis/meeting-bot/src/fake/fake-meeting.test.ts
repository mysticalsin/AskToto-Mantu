import { describe, expect, it } from 'vitest'
import { JoinDeniedError } from '../core/types'
import type { AudioFrame, MeetingSession } from '../core/types'
import { estimateHz } from './fake-transcriber'
import { BOT_ID, FakeMeetingProvider } from './fake-meeting'
import { VirtualClock } from './virtual-clock'

async function admit(p: FakeMeetingProvider, clock: VirtualClock): Promise<MeetingSession> {
  const ctl = new AbortController()
  const pending = p.join({ joinUrl: p.joinUrl, displayName: 'Métis notes for Ada Example', signal: ctl.signal })
  await clock.advance(1_000)
  return pending
}

describe('FakeMeetingProvider', () => {
  it('matches only its own urls and uses synthetic names', () => {
    const p = new FakeMeetingProvider({ clock: new VirtualClock() })
    expect(p.matches(p.joinUrl)).toBe(true)
    expect(p.matches('https://meet.google.com/abc-defg-hij')).toBe(false)
  })

  it('admits the bot into the roster and removes it on leave', async () => {
    const clock = new VirtualClock()
    const p = new FakeMeetingProvider({ clock })
    p.participantJoins(0, { id: 'a', name: 'Ada Example', isHost: true })
    p.participantJoins(2_000, { id: 'b', name: 'Ben Sample' })
    const s = await admit(p, clock)
    const seen: string[][] = []
    s.onRoster((r) => seen.push(r.map((x) => x.name)))
    expect(s.roster().map((x) => x.name)).toEqual(['Ada Example', 'Métis notes for Ada Example'])
    expect(s.roster().find((x) => x.id === BOT_ID)?.isBot).toBe(true)
    await clock.advance(2_000)
    expect(seen.at(-1)).toContain('Ben Sample')
    await s.leave('test')
    expect(p.leaveReason).toBe('test')
    expect(s.roster().some((x) => x.isBot)).toBe(false)
    expect(await s.ended()).toEqual({ kind: 'ended' })
  })

  it('reports camera and mic off, or on for the misbehaving adapter', async () => {
    const c1 = new VirtualClock()
    expect((await admit(new FakeMeetingProvider({ clock: c1 }), c1)).mediaState()).toEqual({
      cameraOn: false,
      micOn: false
    })
    const c2 = new VirtualClock()
    const bad = await admit(new FakeMeetingProvider({ clock: c2, cameraStaysOn: true }), c2)
    expect(bad.mediaState().cameraOn).toBe(true)
  })

  it('denies, and aborts a lobby that never answers', async () => {
    const c = new VirtualClock()
    const deny = new FakeMeetingProvider({ clock: c, lobby: { mode: 'deny', delayMs: 500 } })
    const d = deny.join({ joinUrl: deny.joinUrl, displayName: 'x', signal: new AbortController().signal })
    const dErr = d.then(
      () => null,
      (e) => e
    )
    await c.advance(600)
    expect(await dErr).toBeInstanceOf(JoinDeniedError)

    const hang = new FakeMeetingProvider({ clock: c, lobby: { mode: 'timeout', delayMs: 0 } })
    const ctl = new AbortController()
    const h = hang.join({ joinUrl: hang.joinUrl, displayName: 'x', signal: ctl.signal })
    const hErr = h.then(
      () => null,
      (e) => e
    )
    await c.advance(10_000)
    ctl.abort()
    expect(await hErr).toBeInstanceOf(Error)
  })

  it('emits per-speaker tones with the right frequency and the active-speaker timeline', async () => {
    const c = new VirtualClock()
    const p = new FakeMeetingProvider({ clock: c, perSpeakerStreams: true })
    p.speak('a', 3_000, 4_000, 300)
    p.speak('b', 3_000, 4_000, 500)
    const s = await admit(p, c)
    const speakers: (string | null)[] = []
    s.onActiveSpeaker((id) => speakers.push(id))
    const frames: AudioFrame[] = []
    void (async () => {
      for await (const f of s.audio()) frames.push(f)
    })()
    await c.advance(5_000)
    expect(speakers).toEqual(['a', 'b', null]) // a first; when both end at once, a clears before b
    const byA = frames.filter((f) => f.speakerId === 'a')
    const byB = frames.filter((f) => f.speakerId === 'b')
    expect(byA.length).toBeGreaterThan(0)
    expect(byB.length).toBe(byA.length)
    const hzA = estimateHz(byA[0].pcm16)
    const hzB = estimateHz(byB[0].pcm16)
    expect(Math.abs(hzA - 300)).toBeLessThan(10)
    expect(Math.abs(hzB - 500)).toBeLessThan(10)
  })

  it('mixes concurrent speakers into one stream with no speaker id', async () => {
    const c = new VirtualClock()
    const p = new FakeMeetingProvider({ clock: c })
    p.speak('a', 2_000, 3_000, 300)
    p.speak('b', 2_000, 3_000, 500)
    const s = await admit(p, c)
    const frames: AudioFrame[] = []
    void (async () => {
      for await (const f of s.audio()) frames.push(f)
    })()
    await c.advance(4_000)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every((f) => f.speakerId === null)).toBe(true)
  })

  it('delivers chat only after the bot joined, ends on host removal, and refuses chat afterwards', async () => {
    const c = new VirtualClock()
    const p = new FakeMeetingProvider({ clock: c })
    p.chat(500, 'a', 'before join')
    p.chat(3_000, 'a', 'after join')
    p.removeBot(5_000)
    const s = await admit(p, c)
    const msgs: string[] = []
    s.onChat((m) => msgs.push(m.text))
    await c.advance(6_000)
    expect(msgs).toEqual(['after join'])
    expect(await s.ended()).toEqual({ kind: 'removed_by_host' })
    await expect(s.sendChat('hi')).rejects.toThrow()
  })
})
