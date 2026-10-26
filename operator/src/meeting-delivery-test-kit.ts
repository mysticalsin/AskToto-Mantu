/** Test-only: an ended CAP-41 session with a ready summary, built through the real claim protocol on node:sqlite. */
import {
  acquire,
  appendTranscriptChunk,
  leave,
  markInMeeting,
  type DeliveryPreference
} from './meeting-claims'
import { SEC, T0, enrol, mkey, sk, type Kit } from './meeting-claims-test-kit'
import type { SummaryInput } from './meeting-delivery'

export interface TestUser {
  userId: string
  name: string
  delivery: DeliveryPreference
  deviceId?: string
}

export const END_AT = T0 + 3_600_000

/** Synthetic three-part notes plus the markdown export (transcript and metrics) the summary worker would produce. */
export const SUMMARY: SummaryInput = {
  title: 'Launch sync',
  notes: {
    overview: 'The team agreed the launch date and who owns what.',
    keyPoints: [{ topic: 'Launch date', speaker: 'Ada Example', text: 'Ship on the first Tuesday.' }],
    actionItems: [
      { text: 'Send the launch checklist', owner: 'Ada Example' },
      { text: 'Book the review room', owner: 'Bob Example' },
      { text: 'Update the status page', owner: null }
    ]
  },
  markdown: [
    '# Launch sync',
    '',
    '## Overview',
    '',
    'The team agreed the launch date and who owns what.',
    '',
    '## Key points',
    '',
    '- **Launch date** (Ada Example): Ship on the first Tuesday.',
    '',
    '## Action items',
    '',
    '- Send the launch checklist (Ada Example)',
    '- Book the review room (Bob Example)',
    '- Update the status page (Unassigned)',
    '',
    '## Transcript',
    '',
    '[00:01] Ada Example: Ship on the first Tuesday.',
    '[00:09] Cleo Demo: Sounds good to me.',
    '',
    '## Metrics',
    '',
    '| Speaker | Talk ratio |',
    '| --- | --- |',
    '| Ada Example | 60.0% |',
    '| Cleo Demo | 40.0% |'
  ].join('\n')
}

/**
 * Enrols the users (first one wins the lease), records two transcript chunks and ends the meeting, so the session is
 * `ended` with `summary_ready_at` set. Returns the claim id of every user.
 */
export async function endedMeeting(kit: Kit, users: TestUser[], keyN = 1): Promise<{ /** The stored session key. */ meetingKey: string; claims: Record<string, string> }> {
  const claims: Record<string, string> = {}
  let i = 0
  for (const u of users) {
    claims[u.userId] = await enrol(kit.db, {
      userId: u.userId,
      now: T0 + i++ * SEC,
      meetingKey: mkey(keyN),
      displayName: u.name,
      delivery: u.delivery,
      ...(u.deviceId ? { deviceId: u.deviceId } : {})
    })
  }
  const first = claims[users[0].userId]
  const won = await acquire(kit.db, { now: T0 + 10 * SEC, claimId: first })
  if (!won.acquired) throw new Error('setup: acquire')
  await markInMeeting(kit.db, { now: T0 + 11 * SEC, claimId: first, epoch: won.epoch })
  for (const seq of [0, 1]) {
    await appendTranscriptChunk(kit.db, {
      now: T0 + 12 * SEC,
      claimId: first,
      epoch: won.epoch,
      seq,
      startMs: seq * 1000,
      endMs: seq * 1000 + 900,
      textSealed: new TextEncoder().encode(`sealed-${seq}`)
    })
  }
  const left = await leave(kit.db, { now: END_AT, claimId: first, epoch: won.epoch, reason: 'meeting_ended' })
  if (!left.ok || !left.summaryReady) throw new Error('setup: leave')
  return { meetingKey: sk(mkey(keyN)), claims }
}
