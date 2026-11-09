import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TranscriptLine } from '@shared/transcript-line'
import { atomicSavedWrite } from '../../../infra/storage/atomic-saved-write'
import { createStorageGateway } from '../../../infra/storage/gateway'
import { canonicalizeIncrementalMeetingRecord } from '../../../infra/storage/incremental-record-canonical'
import { issueIncrementalRecordReceipt } from '../../../infra/storage/incremental-record-receipt'
import { createIncrementalMeetingAppender } from '../incremental-meeting-journal'
import { createIncrementalMeetingJournalFileStorage } from '../incremental-meeting-journal-files'
import { LOCAL_JOURNAL_DETECTOR, liveMeetingJournalDirectory, liveMeetingJournalId } from '../live-meeting-journal'
import { LIVE_MEETING_JOURNAL_LIMITS, LIVE_MEETING_JOURNAL_STORAGE_BUDGET } from '../live-meeting-journal-policy'
import { realKeys } from './live-journal-fixtures'

/**
 * Writes a journal that holds on-device records (and cloud records for lines that carry speech) through the existing
 * appender and encrypted file storage, the same stack the live journal uses. It does not use any `appendLocal`.
 * A line without `speech` becomes a `local-final` record; a line with a cloud segment becomes a `cloud-final` record.
 */
export async function writeMixedJournal(options: {
  userData: string
  startedAt: number
  ownerKey: string | null
  lines: readonly TranscriptLine[]
}): Promise<void> {
  const meetingId = liveMeetingJournalId(options.startedAt, options.ownerKey)
  const directory = liveMeetingJournalDirectory(options.userData, meetingId)
  const records = join(directory, 'records')
  await mkdir(records, { recursive: true, mode: 0o700 })
  const key = realKeys.generate()
  try {
    const wrapped = realKeys.wrap(key)
    if (!wrapped.ok) throw new Error('fixture key wrap refused')
    if (!(await realKeys.writeFile(join(directory, 'key.v1'), wrapped.wrapped)).ok) throw new Error('fixture key write')
    await atomicSavedWrite(
      join(directory, 'meeting.v1'),
      Buffer.from(JSON.stringify({ v: 1, startedAt: options.startedAt }), 'utf8')
    )
    const storage = createIncrementalMeetingJournalFileStorage({
      root: records,
      meetingId,
      key: Uint8Array.from(key),
      maxJournalBytes: LIVE_MEETING_JOURNAL_LIMITS.maxJournalBytes,
      ...LIVE_MEETING_JOURNAL_STORAGE_BUDGET,
      isCurrent: () => true,
      gateway: createStorageGateway({ root: () => records, detector: LOCAL_JOURNAL_DETECTOR })
    })
    if (!storage) throw new Error('fixture storage configuration refused')
    try {
      const initialized = await storage.initialize()
      if (initialized.status !== 'ok') throw new Error('fixture storage did not initialize')
      const appender = createIncrementalMeetingAppender({
        meetingId,
        readLimits: () => LIVE_MEETING_JOURNAL_LIMITS,
        isCurrent: () => true,
        canonicalizeRecord: async (bytes, binding) => {
          const source = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
          const result = canonicalizeIncrementalMeetingRecord(source, binding.limits, binding.maxCanonicalBytes)
          if (!result.ok) throw new Error(result.reason)
          const receipt = issueIncrementalRecordReceipt(result.value, binding)
          if (!receipt) throw new Error('INVALID_RECORD')
          return receipt
        },
        storage
      })
      let revision = initialized.snapshot.acceptedRevision
      for (const line of options.lines) {
        const speech = line.speech
        const record =
          speech && speech.type === 'segment'
            ? {
                identity: {
                  kind: 'cloud',
                  captureId: speech.captureId,
                  captureGeneration: speech.captureGeneration,
                  streamGeneration: speech.segment.stream.generation,
                  track: speech.segment.stream.track,
                  epoch: speech.segment.stream.epoch,
                  segmentIndex: speech.segment.index
                },
                source: 'cloud-final',
                line
              }
            : { identity: { kind: 'local', recordId: randomUUID() }, source: 'local-final', line }
        const result = await appender.append(new TextEncoder().encode(JSON.stringify(record)), revision)
        if (result.status !== 'durable') throw new Error(`fixture append refused: ${result.status}`)
        revision = result.revision
      }
    } finally {
      storage.dispose()
    }
  } finally {
    key.fill(0)
  }
}

/** An on-device final: no speech frame, so it is identified in memory by its clock, role and text. */
export function localLine(startedAt: number, index: number, text = `synthetic local line ${index}`): TranscriptLine {
  return { speaker: index % 2 === 0 ? 'you' : 'them', text, t: startedAt + index * 5_000 }
}
