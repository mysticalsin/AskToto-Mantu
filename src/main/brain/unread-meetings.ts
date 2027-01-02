/**
 * Meetings no model has read yet, with only what is certain about them: title, date, and attendees when the note
 * names them. Nothing is guessed from the text.
 */
import { basename, join } from 'node:path'
import type { BrainIndex } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { coachDay } from '@shared/live-coach/coach-day'
import { parse, readMeetingFields } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { cachedMeeting, cachedText } from '../history-cache'
import { mapWithConcurrency } from '../infra/concurrency'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { resolveMeetingsFolder } from '../infra/storage/paths'
import { APP_NOTE_FILE, readSourceText } from './inputs'
import { newestFirst } from './inputs-order'
import { isPendingIngestRecord } from './ledger-state'
import { retentionGate } from './retention-stage'

export interface UnreadMeeting {
  file: string
  title: string
  date: string
  attendees: string[]
  state: 'waiting' | 'failed'
}

/** The most meetings whose note is opened for a title; a longer backlog lists its newest ones and counts them all. */
const LIMIT = 200
/** Few enough that a note on a slow folder is not timed out waiting behind the others. */
const NOTES_AT_ONCE = 4
const headers = new Map<string, { version: string; header: Omit<UnreadMeeting, 'state' | 'file'> }>()

/** The names under `attendees:` in the frontmatter, without their e-mail addresses. */
function attendeesOf(text: string): string[] {
  const lines = parse(text)?.lines ?? []
  const start = lines.findIndex((line) => /^attendees:\s*$/.test(line))
  const names: string[] = []
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    const item = /^\s+-\s*(.*)$/.exec(line)
    if (!item) break
    const name = item[1]!
      .replace(/\s*<[^>]*>/, '')
      .replace(/^["']|["']$/g, '')
      .trim()
    if (name) names.push(name)
  }
  return names
}

export async function unreadMeetings(
  s: Settings,
  ledger: BrainIndex['ingested'],
  confidential: ReadonlySet<string>
): Promise<{ unread: UnreadMeeting[]; unread_total: Record<UnreadMeeting['state'], number> }> {
  const rows = Object.entries(ledger)
    // Team-folder meetings are not on the user's own list.
    .filter(([key, r]) => !r.ok && !key.includes('/') && !confidential.has(key) && !APP_NOTE_FILE.test(basename(key)))
    .map(([key, record]) => ({ key, record }))
  const stateOf = (record: BrainIndex['ingested'][string]): UnreadMeeting['state'] =>
    isPendingIngestRecord(record) ? 'waiting' : 'failed'
  const total = { waiting: 0, failed: 0 }
  for (const { record } of rows) total[stateOf(record)] += 1
  const shown = newestFirst(rows).slice(0, LIMIT)
  const folder = resolveMeetingsFolder(s)
  // A kept header stands only for the file it was read from: a note flagged confidential after the confidential set
  // was taken has a new stamp, though its ledger version has not moved.
  const looked = await classifyAll(
    storageAt(folder),
    shown.map(({ key }) => key)
  )
  const found = await mapWithConcurrency(shown, NOTES_AT_ONCE, async ({ key, record }) => {
    const file = looked.get(key)
    const stamp =
      file && 'version' in file ? `${file.version.mtimeMs}:${file.version.ctimeMs}:${file.version.size}` : ''
    const version = `${record.sourceVersion ?? record.at}:${stamp}`
    const cached = headers.get(key)
    if (stamp && cached?.version === version) return cached
    if (file?.status === 'missing' || file?.status === 'dataless') return undefined
    // The disk, or the check whether the note is on this device, gave no answer: null, so it stays counted.
    if (file?.status !== 'ok') return null
    if (file.isSymlink || !file.isRegular) return null
    const maxBytes = getMeetingSpeechReadLimitBytes()
    if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 1) return null
    const fullPath = join(folder, key)
    const hit = cachedMeeting(fullPath, file.version)
    if (hit?.flagged === true || hit?.sum?.confidential) return undefined
    const historyText =
      hit?.sum &&
      file.version.size <= maxBytes &&
      hit.sum.mode !== 'ask' &&
      !hit.sum.locked &&
      !hit.sum.unavailable &&
      !hit.sum.notDownloaded
        ? cachedText(fullPath)
        : undefined
    // Only reuse stat-validated History text when it carries intact non-ask frontmatter (non-ask transcripts
    // already passed through publicMeetingTextAsync); otherwise fall back to readSourceText.
    let text: string
    if (historyText && parse(historyText) !== null && readMeetingFields(historyText).type !== 'ask') {
      text = historyText
    } else {
      const source = await readSourceText(fullPath)
      if (source.status === 'unreadable') return null
      if (source.status !== 'ok') return undefined
      text = source.text
    }
    // A note covered by a retention rule (a confidential flag set since the confidential set was taken is one) is
    // not listed.
    if (retentionGate(s, text)) return undefined
    const fields = readMeetingFields(text)
    const header = {
      title: fields.title || key.replace(/\.md$/, ''),
      date: coachDay(fields.date || '').slice(0, 10),
      attendees: attendeesOf(text)
    }
    headers.set(key, { version, header })
    return { version, header }
  })
  const out: UnreadMeeting[] = []
  shown.forEach(({ key, record }, i) => {
    const header = found[i]?.header
    if (header) out.push({ file: key, ...header, state: stateOf(record) })
    // Only a note that is gone, not on this device or covered by a retention rule comes off the total.
    else if (found[i] !== null) total[stateOf(record)] -= 1
  })
  return { unread: out, unread_total: total }
}
