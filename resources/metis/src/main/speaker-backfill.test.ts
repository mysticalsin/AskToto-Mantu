import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { createSpeakerBackfill, type SpeakerBackfillDeps } from './speaker-backfill'
import type { SpeakerEnrollmentSnapshot, SpeakerId } from './speaker-id'

const T0 = 1_700_000_000_000
const TEXT = "Let's lock the Q3 roadmap today"
const saved: TranscriptLine[] = [{ speaker: 'them', text: TEXT, t: T0 + 10_000, name: 'Speaker 1' }]
const snapshot = Object.freeze({}) as SpeakerEnrollmentSnapshot

function setup(overrides: Partial<SpeakerBackfillDeps> = {}) {
  const order: string[] = []
  const enrollFromSnapshot = vi.fn((_snapshot: unknown, _pairs: readonly unknown[]) => {
    order.push('enroll')
    return 1
  })
  const id = { enrollFromSnapshot } as unknown as SpeakerId
  const deps: SpeakerBackfillDeps = {
    requireAuth: () => true,
    getSettings: () => ({}) as Settings,
    safeMeetingBasename: (file) => file,
    recallRead: async () => ({ ok: true, lines: saved, startedAt: T0 }),
    fetchTeamsTranscript: async () => ({ entries: [{ name: 'Alice Johnson', text: TEXT, tSec: T0 / 1000 + 10 }] }),
    operatorName: () => 'Operator',
    // Like the real lane: the transform runs on the lines read at write time, and its result is what gets written.
    updateTranscript: vi.fn(async (_settings, _file, transform) => {
      if (!transform(saved)) return { ok: true }
      order.push('write')
      return { ok: true }
    }),
    meetingPath: (_settings, file) => `/meetings/${file}`,
    enqueueIngest: vi.fn(async () => {
      order.push('reingest')
    }),
    speakerEnabled: () => true,
    speakerId: () => id,
    existingSpeakerId: () => id,
    audit: vi.fn(),
    warn: vi.fn(),
    logFailure: vi.fn(),
    ...overrides
  }
  return { deps, enrollFromSnapshot, order }
}

describe('createSpeakerBackfill (moved out of the main entry)', () => {
  it('names the lines, writes, then re-ingests, and enrols nobody (ISSUES 12:03, 12:06)', async () => {
    const { deps, enrollFromSnapshot, order } = setup()
    await expect(createSpeakerBackfill(deps)('meeting.md', snapshot)).resolves.toEqual({ ok: true, named: 1 })
    expect(order.slice(0, 3)).toEqual(['write', 'reingest', 'enroll'])
    expect(deps.enqueueIngest).toHaveBeenCalledWith('/meetings/meeting.md', { force: true, reingest: true })
    // The one-shot token is only consumed, with no names.
    expect(enrollFromSnapshot).toHaveBeenCalledTimes(1)
    expect(enrollFromSnapshot).toHaveBeenCalledWith(snapshot, [])
    expect(deps.audit).toHaveBeenCalledWith('transcript.speakers_backfilled', { named: 1 })
    expect(deps.audit).not.toHaveBeenCalledWith('speaker.auto_enrolled', expect.anything())
  })

  it('a failed write enrolls nothing and still consumes the snapshot', async () => {
    const { deps, enrollFromSnapshot } = setup({ updateTranscript: async () => ({ ok: false, error: 'write failed' }) })
    await expect(createSpeakerBackfill(deps)('meeting.md', snapshot)).resolves.toEqual({
      ok: false,
      error: 'write failed'
    })
    expect(enrollFromSnapshot).toHaveBeenCalledTimes(1)
    expect(enrollFromSnapshot).toHaveBeenCalledWith(snapshot, [])
    expect(deps.enqueueIngest).not.toHaveBeenCalled()
  })

  it('a skipped Microsoft sign-in never fetches a Teams transcript', async () => {
    const fetchTeamsTranscript = vi.fn(async () => ({ entries: [] }))
    const { deps, enrollFromSnapshot } = setup({
      getSettings: () => ({ microsoftAuth: 'skipped' }) as Settings,
      fetchTeamsTranscript
    })
    await expect(createSpeakerBackfill(deps)('meeting.md', snapshot)).resolves.toEqual({
      ok: false,
      error: 'Sign in to enable'
    })
    expect(fetchTeamsTranscript).not.toHaveBeenCalled()
    expect(enrollFromSnapshot).toHaveBeenCalledWith(snapshot, [])
  })

  it('refuses without a sign-in or a safe file name, consuming the snapshot either way', async () => {
    const signedOut = setup({ requireAuth: () => false })
    await expect(createSpeakerBackfill(signedOut.deps)('meeting.md', snapshot)).resolves.toEqual({
      ok: false,
      error: 'Sign in with your Mantu account first.'
    })
    expect(signedOut.enrollFromSnapshot).toHaveBeenCalledWith(snapshot, [])

    const unsafe = setup({ safeMeetingBasename: () => null })
    await expect(createSpeakerBackfill(unsafe.deps)('../x.md')).resolves.toEqual({
      ok: false,
      error: 'Invalid meeting file name.'
    })
  })

  it('answers quietly when there is no Teams transcript or no line matched', async () => {
    const none = setup({ fetchTeamsTranscript: async () => null })
    await expect(createSpeakerBackfill(none.deps)('meeting.md')).resolves.toEqual({ ok: true, named: 0 })
    const unmatched = setup({ fetchTeamsTranscript: async () => ({ entries: [] }) })
    await expect(createSpeakerBackfill(unmatched.deps)('meeting.md')).resolves.toEqual({ ok: true, named: 0 })
    expect(unmatched.deps.updateTranscript).not.toHaveBeenCalled()
  })

  it('a manual backfill with no snapshot never enrolls', async () => {
    const { deps, enrollFromSnapshot } = setup()
    await expect(createSpeakerBackfill(deps)('meeting.md')).resolves.toEqual({ ok: true, named: 1 })
    expect(enrollFromSnapshot).not.toHaveBeenCalled()
  })

  it('does not enroll when speaker identification is off, but still consumes the snapshot', async () => {
    const { deps, enrollFromSnapshot } = setup({ speakerEnabled: () => false })
    await expect(createSpeakerBackfill(deps)('meeting.md', snapshot)).resolves.toEqual({ ok: true, named: 1 })
    expect(enrollFromSnapshot).toHaveBeenCalledTimes(1)
    expect(enrollFromSnapshot).toHaveBeenCalledWith(snapshot, [])
  })

  it('turns an unexpected failure into a quiet error result', async () => {
    const { deps } = setup({
      recallRead: async () => {
        throw new Error('boom')
      }
    })
    await expect(createSpeakerBackfill(deps)('meeting.md')).resolves.toEqual({
      ok: false,
      error: 'Could not backfill speaker names.'
    })
    expect(deps.logFailure).toHaveBeenCalledTimes(1)
  })
})
