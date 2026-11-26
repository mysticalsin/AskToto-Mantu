import { describe, expect, it, vi } from 'vitest'
import { INTEL_CUE_GAP_MS, type IntelBrief } from '@shared/live-coach/company-intel'
import { INTEL_POLL_MS, createCompanyIntelFeed } from './company-intel-feed'

const bullet = (text: string) => ({ text, tip: '', sourceId: 'gdelt-news', sourceName: 'Reuters', date: '2026-11-12', url: 'https://www.reuters.com/a' })
const BRIEF: IntelBrief = { company: 'Acme', generatedAtMs: 1, bullets: [bullet('First fact'), bullet('Second fact')] }
const line = (text: string) => ({ t: 1, speaker: 'them' as const, text, provisional: false }) as never
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('company intel feed', () => {
  it('asks main with company names only, never a line', async () => {
    const intelCues = vi.fn(async () => BRIEF)
    const feed = createCompanyIntelFeed({ intelCues })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [line('we pay 40000 euros to Acme Corp, call me on 0612345678')] })
    expect(intelCues).toHaveBeenCalledWith({ meetingStartedAt: 5, mentions: ['Acme Corp'] })
    expect(JSON.stringify(intelCues.mock.calls)).not.toMatch(/40000|0612/)
  })
  it('offers one cue at a time, one per two minutes, as a context cue with its citation', async () => {
    const feed = createCompanyIntelFeed({ intelCues: async () => BRIEF })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    await flush()
    const first = feed.cues(1000)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ type: 'context', say: 'First fact', why: 'Reuters, 12 Nov' })
    expect(feed.cues(2000)).toEqual(first)
    expect(feed.cues(1000 + 61_000)).toEqual([])
    const second = feed.cues(1000 + INTEL_CUE_GAP_MS)
    expect(second[0]?.say).toBe('Second fact')
    expect(feed.cues(1000 + 3 * INTEL_CUE_GAP_MS)).toEqual([])
  })
  it('polls at most every twenty seconds and never twice at once', async () => {
    const intelCues = vi.fn(async () => BRIEF)
    const feed = createCompanyIntelFeed({ intelCues })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    feed.tick({ meetingStartedAt: 5, now: 5000, lines: [] })
    await flush()
    feed.tick({ meetingStartedAt: 5, now: INTEL_POLL_MS - 1, lines: [] })
    expect(intelCues).toHaveBeenCalledTimes(1)
    feed.tick({ meetingStartedAt: 5, now: INTEL_POLL_MS, lines: [] })
    expect(intelCues).toHaveBeenCalledTimes(2)
  })
  it('does nothing with no api, no answer or a failing call', async () => {
    const none = createCompanyIntelFeed({})
    none.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    expect(none.cues(0)).toEqual([])
    const nul = createCompanyIntelFeed({ intelCues: async () => null })
    nul.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    await flush()
    expect(nul.cues(0)).toEqual([])
    const bad = createCompanyIntelFeed({ intelCues: async () => { throw new Error('x') } })
    bad.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    await flush()
    expect(bad.cues(0)).toEqual([])
  })
  it('keeps polling mentions but does not dump bullets while the model is on', async () => {
    const intelCues = vi.fn(async () => BRIEF)
    const feed = createCompanyIntelFeed({ intelCues })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [line('we pay Acme Corp')] })
    await flush()
    expect(intelCues).toHaveBeenCalledWith({ meetingStartedAt: 5, mentions: ['Acme Corp'] })
    expect(feed.cues(1_000, { modelAvailable: true, silentForMs: 1_000 })).toEqual([])
    expect(feed.cues(1_000 + INTEL_CUE_GAP_MS, { modelAvailable: true, silentForMs: 1_000 })).toEqual([])
    const warm = feed.cues(90_000, { modelAvailable: true, silentForMs: 90_000 })
    expect(warm).toHaveLength(1)
    expect(warm[0]?.say).toBe('First fact')
    expect(feed.cues(91_000, { modelAvailable: true, silentForMs: 200_000 })).toEqual(warm)
    expect(feed.cues(90_000 + 61_000, { modelAvailable: true, silentForMs: 200_000 })).toEqual([])
  })

  it('keeps the cited two-minute fallback while the model is off', async () => {
    const feed = createCompanyIntelFeed({ intelCues: async () => BRIEF })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    await flush()
    expect(feed.cues(1_000, { modelAvailable: false, silentForMs: 1_000 })[0]?.say).toBe('First fact')
  })

  it('reset forgets the held cue and drops an answer still on its way', async () => {
    let release: (b: IntelBrief) => void = () => undefined
    const feed = createCompanyIntelFeed({ intelCues: () => new Promise((r) => (release = r)) })
    feed.tick({ meetingStartedAt: 5, now: 0, lines: [] })
    feed.reset()
    release(BRIEF)
    await flush()
    expect(feed.cues(10)).toEqual([])
  })
})
