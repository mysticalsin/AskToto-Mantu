import { lstat, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TranscriptLine } from '@shared/transcript-line'
import { accountScope } from '../../account-settings'
import { formerLocalOwner } from '../../infra/storage/local-owner'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import { createStorageGateway } from '../../infra/storage/gateway'
import { canonicalizeIncrementalMeetingRecord } from '../../infra/storage/incremental-record-canonical'
import { issueIncrementalRecordReceipt } from '../../infra/storage/incremental-record-receipt'
import type {
  ContentKeyUnwrapResult,
  ContentKeyWrapResult,
  WrappedKeyFileReadResult,
  WrappedKeyFileWriteResult
} from '../../infra/security/content-key-wrap'
import { createIncrementalMeetingAppender } from './incremental-meeting-journal'
import { createIncrementalMeetingJournalFileStorage } from './incremental-meeting-journal-files'
import {
  LOCAL_JOURNAL_DETECTOR,
  liveMeetingJournalDirectory,
  liveMeetingJournalId,
  liveMeetingLocalRecordId
} from './live-meeting-journal'
import { LIVE_MEETING_JOURNAL_LIMITS, LIVE_MEETING_JOURNAL_STORAGE_BUDGET } from './live-meeting-journal-policy'

/**
 * Appends lines recovered from a crashed meeting's audio to the live journal that relaunch already merges.
 * Same record shape as an on-device final. Never logs the lines. Returns false without deleting anything here;
 * the caller keeps the audio when this is false.
 */
export interface RecoveredJournalKeys {
  generate(): Buffer
  wrap(key: Buffer): ContentKeyWrapResult
  unwrap(wrapped: string): ContentKeyUnwrapResult
  writeFile(path: string, wrapped: string): Promise<WrappedKeyFileWriteResult>
  readFile(path: string): Promise<WrappedKeyFileReadResult>
}

export async function appendRecoveredTranscript(deps: {
  userDataPath: string
  ownerKey: string | null
  startedAt: number
  lines: readonly TranscriptLine[]
  keys: RecoveredJournalKeys
}): Promise<boolean> {
  if (!Number.isSafeInteger(deps.startedAt) || deps.startedAt <= 0) return false
  const lines = deps.lines.filter(isStoredLine)
  if (lines.length === 0) return false
  const meetingId = await journalIdFor(deps.userDataPath, deps.startedAt, deps.ownerKey)
  const directory = liveMeetingJournalDirectory(deps.userDataPath, meetingId)
  const records = join(directory, 'records')
  let key: Buffer | undefined
  let storage: ReturnType<typeof createIncrementalMeetingJournalFileStorage> | undefined
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const entry = await lstat(directory)
    if (!entry.isDirectory() || entry.isSymbolicLink()) return false
    const keyPath = join(directory, 'key.v1')
    const stored = await deps.keys.readFile(keyPath)
    if (stored.ok) {
      const unwrapped = deps.keys.unwrap(stored.wrapped)
      if (!unwrapped.ok) return false
      key = unwrapped.key
    } else if (stored.reason === 'missing') {
      if (await dirHasEntries(records)) return false
      key = deps.keys.generate()
      const wrapped = deps.keys.wrap(key)
      if (!wrapped.ok || !(await deps.keys.writeFile(keyPath, wrapped.wrapped)).ok) return false
    } else {
      return false
    }
    if (key.byteLength !== 32) return false
    await mkdir(records, { recursive: true, mode: 0o700 })
    await writeStart(directory, deps.startedAt)
    storage = createIncrementalMeetingJournalFileStorage({
      root: records,
      meetingId,
      key: Uint8Array.from(key),
      maxJournalBytes: LIVE_MEETING_JOURNAL_LIMITS.maxJournalBytes,
      ...LIVE_MEETING_JOURNAL_STORAGE_BUDGET,
      isCurrent: () => true,
      gateway: createStorageGateway({ root: () => records, detector: LOCAL_JOURNAL_DETECTOR })
    })
    if (!storage) return false
    const initialized = await storage.initialize()
    if (initialized.status !== 'ok') return false
    const limits = LIVE_MEETING_JOURNAL_LIMITS
    const appender = createIncrementalMeetingAppender({
      meetingId,
      readLimits: () => limits,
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
    for (const line of lines) {
      const record = {
        identity: {
          kind: 'local' as const,
          recordId: liveMeetingLocalRecordId(deps.startedAt, `audio:${line.speaker}:${line.t}`)
        },
        source: 'local-final' as const,
        line: { speaker: line.speaker, text: line.text, t: line.t }
      }
      const result = await appender.append(new TextEncoder().encode(JSON.stringify(record)), revision)
      if (result.status !== 'durable') return false
      if (!result.duplicate) revision = result.revision
    }
    return true
  } catch {
    return false
  } finally {
    storage?.dispose()
    key?.fill(0)
  }
}

/** A meeting begun without a sign-in keeps its one journal: a second one would hide the lines in the first. */
async function journalIdFor(userDataPath: string, startedAt: number, ownerKey: string | null): Promise<string> {
  const own = liveMeetingJournalId(startedAt, ownerKey)
  const former = formerLocalOwner(accountScope(), ownerKey)
  if (!former) return own
  const before = liveMeetingJournalId(startedAt, former.ownerKey)
  const there = (id: string): Promise<boolean> =>
    lstat(liveMeetingJournalDirectory(userDataPath, id)).then(
      () => true,
      () => false
    )
  return !(await there(own)) && (await there(before)) ? before : own
}

function isStoredLine(line: TranscriptLine): boolean {
  return (
    (line.speaker === 'you' || line.speaker === 'them' || line.speaker === 'unknown') &&
    typeof line.text === 'string' &&
    line.text.trim() !== '' &&
    Number.isSafeInteger(line.t) &&
    line.speech === undefined &&
    line.provisional !== true
  )
}

async function dirHasEntries(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length > 0
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT'
  }
}

async function writeStart(directory: string, startedAt: number): Promise<void> {
  const path = join(directory, 'meeting.v1')
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') return
    await atomicSavedWrite(path, Buffer.from(JSON.stringify({ v: 1, startedAt }), 'utf8'))
  }
}
