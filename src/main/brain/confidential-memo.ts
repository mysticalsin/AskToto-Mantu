/**
 * The set of meetings that must stay out of an ask's context, for the ask hot path.
 *
 * `readConfidentialMeetings` reads and decodes every saved meeting file to find the ones flagged confidential, which
 * on an ask that matched a person, account or deal cost a full folder read before the first token (about 0.2 ms per
 * file, so a few hundred ms for a large archive, past the 1.5 s a CLI answer waits for context). The answer for an
 * unchanged folder does not change, so it is kept here and trusted only while a stat of every file in the own and
 * team folders (name, size, modification and change time) and the team keys the ingest index remembers are exactly
 * what they were when it was read. A flag set on a meeting rewrites that file, so the very next ask re-reads it. The
 * publish paths keep calling `readConfidentialMeetings` directly: they stay fresh on every call.
 *
 * An unreadable file is excluded by the read itself (fail closed); the time limit below only bounds how long a
 * since-fixed one (a locked key, a cloud file now on disk) stays excluded without its stat changing.
 */
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { resolveMeetingsFolder } from '../transcripts'
import { readIndex } from './store'
import { readConfidentialMeetings } from './publish'

const MEMO_TTL_MS = 5 * 60_000
const STAT_BATCH = 64

interface Entry {
  fingerprint: string
  at: number
  value: Set<string>
}

let current: Entry | undefined
let inFlight: { fingerprint: string; promise: Promise<Set<string>> } | undefined

export function resetConfidentialMemoForTests(): void {
  current = undefined
  inFlight = undefined
}

async function folderStamp(folder: string, out: string[]): Promise<void> {
  let names: string[]
  try {
    names = (await readdir(folder)).sort()
  } catch {
    out.push(`${folder}\0absent`)
    return
  }
  out.push(`${folder}\0${names.length}`)
  for (let i = 0; i < names.length; i += STAT_BATCH) {
    const batch = names.slice(i, i + STAT_BATCH)
    const stamps = await Promise.all(
      batch.map((name) =>
        stat(join(folder, name)).then(
          (st) => `${name}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`,
          () => `${name}:x`
        )
      )
    )
    out.push(...stamps)
  }
}

/** One digest over everything the confidential set is derived from. */
export async function meetingsCorpusStamp(s: Settings): Promise<string> {
  const parts: string[] = []
  await folderStamp(resolveMeetingsFolder(s), parts)
  for (const team of s.teamTranscriptFolders ?? []) if (team) await folderStamp(team, parts)
  for (const key of Object.keys(readIndex(s).ingested)) if (key.startsWith('team/')) parts.push(key)
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

/** Same result as `compute` (default `readConfidentialMeetings`), re-read only when the folders changed. */
export async function readConfidentialMeetingsMemo(
  s: Settings,
  compute: (s: Settings) => Promise<Set<string>> = readConfidentialMeetings
): Promise<Set<string>> {
  const fingerprint = await meetingsCorpusStamp(s)
  if (current && current.fingerprint === fingerprint && Date.now() - current.at < MEMO_TTL_MS) {
    return new Set(current.value)
  }
  if (inFlight && inFlight.fingerprint === fingerprint) return new Set(await inFlight.promise)
  // The fingerprint was taken before the read: a file changed while it ran no longer matches next time.
  const promise = compute(s)
  const flight = { fingerprint, promise }
  inFlight = flight
  try {
    const value = await promise
    current = { fingerprint, at: Date.now(), value: new Set(value) }
    return new Set(value)
  } finally {
    if (inFlight === flight) inFlight = undefined
  }
}
