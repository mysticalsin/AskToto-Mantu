import { describe, expect, it } from 'vitest'
import {
  coachFeedAfterPartition,
  coachPastFromRecall,
  coachRecallEffectKey,
  isUnreadableRecallRow,
  settleCoachRecall,
  withheldRecallSearch
} from './coach-recall'

const row = (title: string, extra: Record<string, unknown> = {}) => ({
  file: '2024-01-01_000000-acme.md',
  title,
  date: '',
  mode: 'general',
  durationMin: 0,
  participants: [],
  snippet: '',
  score: 3,
  ...extra
})

describe('AC-2: signed-out recall is withheld', () => {
  it('a signed-out empty search is withheld, not a settled empty library', () => {
    expect(withheldRecallSearch()).toEqual({ hits: [], total: 0, authRequired: true })
    expect(settleCoachRecall(withheldRecallSearch())).toEqual({ pastMeeting: null, settled: false })
    expect(coachPastFromRecall(withheldRecallSearch())).toBeNull()
  })

  it('a real empty library settles with no prior', () => {
    expect(settleCoachRecall({ hits: [], total: 0 })).toEqual({ pastMeeting: null, settled: true })
    expect(coachPastFromRecall({ hits: [] })).toBeNull()
    expect(coachPastFromRecall(null)).toBeNull()
    expect(coachPastFromRecall(undefined)).toBeNull()
    expect(settleCoachRecall(null)).toEqual({ pastMeeting: null, settled: false })
    expect(settleCoachRecall(undefined)).toEqual({ pastMeeting: null, settled: false })
  })

  it('does not brief on a locked, not-downloaded, or unavailable stub title', () => {
    expect(isUnreadableRecallRow({ locked: true })).toBe(true)
    expect(isUnreadableRecallRow({ notDownloaded: true })).toBe(true)
    expect(isUnreadableRecallRow({ unavailable: true })).toBe(true)
    expect(isUnreadableRecallRow(null)).toBe(false)
    expect(isUnreadableRecallRow(undefined)).toBe(false)
    expect(isUnreadableRecallRow({})).toBe(false)
    expect(coachPastFromRecall({ hits: [row('Locked — acme', { locked: true })] })).toBeNull()
    expect(coachPastFromRecall({ hits: [row('Not downloaded — acme', { notDownloaded: true })] })).toBeNull()
    expect(coachPastFromRecall({ hits: [row('Unavailable — acme', { unavailable: true })] })).toBeNull()
    expect(
      coachPastFromRecall({ hits: [row('Could not read this meeting file — acme', { unavailable: true })] })
    ).toBeNull()
    expect(coachPastFromRecall({ hits: [row('Locked — acme')] })).toBeNull()
    expect(coachPastFromRecall({ hits: [row('Locked - acme')] })).toBeNull()
  })

  it('keeps a real title when the body has no snippet, and prefers the snippet', () => {
    expect(coachPastFromRecall({ hits: [row('Acme Q3')] })).toBe('Acme Q3')
    const readable = row('Locked — acme', { snippet: 'Pilot goes live in March', locked: false })
    expect(coachPastFromRecall({ hits: [readable] })).toBe('Pilot goes live in March')
  })

  it('clips a long snippet and ignores blank text', () => {
    const long = 'word '.repeat(80)
    const clipped = coachPastFromRecall({ hits: [row('Acme', { snippet: long })] })
    expect(clipped).not.toBeNull()
    expect(clipped!.endsWith('...')).toBe(true)
    expect(clipped!.length).toBeLessThanOrEqual(280)
    expect(coachPastFromRecall({ hits: [row('   ')] })).toBeNull()
  })

  it('re-runs recall when auth or the partition changes even if the company text does not', () => {
    const signedOut = coachRecallEffectKey('Acme', false, 1)
    const signedIn = coachRecallEffectKey('Acme', true, 1)
    const nextOwner = coachRecallEffectKey('Acme', true, 2)
    expect(signedOut).not.toBe(signedIn)
    expect(signedIn).not.toBe(nextOwner)
    expect(coachRecallEffectKey('  Acme  ', true, 2)).toBe(nextOwner)
    expect(coachRecallEffectKey('', false, 0)).toBe('0\u00000\u0000')
  })
})

describe('coach feed after a partition change [BUG-H-T1131-038]', () => {
  it('clears listening, company, prior, and lines', () => {
    const feed = coachFeedAfterPartition()
    expect(feed).toEqual({
      listening: false,
      mode: '',
      company: '',
      pastMeeting: null,
      lines: []
    })
    expect(coachFeedAfterPartition()).not.toBe(feed)
    expect(coachFeedAfterPartition().lines).not.toBe(feed.lines)
  })
})
