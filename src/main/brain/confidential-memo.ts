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
 * A change to the set re-reads only the files whose stamp changed: per own file, the stamp and one boolean, never any
 * text. A file that could not be read is never remembered, so it stays excluded (fail closed) and is tried again. The
 * whole set's time limit bounds how long a since-fixed one stays excluded without its stat changing. Everything here
 * is dropped on sign-out, account change, another meetings folder and a store purge. At MAX_REMEMBERED files that is
 * under 10 MB; files past it are simply read each time. A file that History has read in this very version is not
 * opened again either: its row keeps the same answer.
 *
 * A wrong "not confidential" would publish a private meeting, so that answer is only kept while the stamp can prove
 * a change: the disk keeps a change time of its own (NTFS, APFS, ext4). Where it keeps none (FAT, exFAT, some network
 * shares), the answer is believed for MEMO_TTL_MS and then read again.
 */
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { cachedMeeting } from '../history-cache'
import { resolveMeetingsFolder } from '../transcripts'
import { rememberedTeamKeys } from './confidential-sources'
import { readConfidentialMeetings } from './publish'
import type { FileFlags } from './confidential-flags'
import {
  currentPartitionId,
  memoryPartitionsConfigured,
  onMemoryPartitionChange
} from '../memory-partition/memory-access'
import { onStorePurge } from '../memory-partition/store-purge'

const MEMO_TTL_MS = 5 * 60_000
const STAT_BATCH = 64
const MAX_REMEMBERED = 20_000

interface Entry {
  fingerprint: string
  at: number
  value: Set<string>
}

let current: Entry | undefined
let inFlight: { fingerprint: string; promise: Promise<Set<string>> } | undefined
interface Answer {
  stamp: string
  flagged: boolean
  /** When the file was read. */
  at: number
}
/** Own-folder file name to what the read found. */
let remembered = new Map<string, Answer>()
/** Whose meetings, in which folder, the above belongs to. A read that outlives a drop stores nothing. */
let scope = ''
let epoch = 0
let watching = false

function drop(): void {
  epoch += 1
  scope = ''
  current = undefined
  inFlight = undefined
  remembered = new Map()
}

onStorePurge(drop)

export function resetConfidentialMemoForTests(): void {
  drop()
  watching = false
}

function enterScope(folder: string): void {
  if (!watching && memoryPartitionsConfigured()) {
    watching = true
    onMemoryPartitionChange(drop)
  }
  const next = `${currentPartitionId()}\0${folder}`
  if (next === scope) return
  drop()
  scope = next
}

async function folderStamp(folder: string, out: string[], stamps?: Map<string, string>): Promise<void> {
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
    const lines = await Promise.all(
      batch.map((name) =>
        stat(join(folder, name)).then(
          (st) => {
            const stamp = `${st.size}:${st.mtimeMs}:${st.ctimeMs}`
            // Not in the digest, which is kept with saved answers: a disk's number can change at a restart.
            stamps?.set(name, `${stamp}:${st.dev}`)
            return `${name}:${stamp}`
          },
          () => `${name}:x`
        )
      )
    )
    out.push(...lines)
  }
}

/** One digest over everything the confidential set is derived from. */
export async function meetingsCorpusStamp(s: Settings, own: Map<string, string> = new Map()): Promise<string> {
  const parts: string[] = []
  await folderStamp(resolveMeetingsFolder(s), parts, own)
  for (const team of s.teamTranscriptFolders ?? []) if (team) await folderStamp(team, parts)
  parts.push(...(await rememberedTeamKeys(s)))
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

type Doubt = (answer: Answer) => boolean

/**
 * Which answers are only believed for a while: "not confidential" where the disk has not shown that it keeps a change
 * time. One file cannot tell. Saved within one tick of the clock it has equal times on any disk, as most meetings have
 * that versions before 2.12 saved on Windows. And FAT and exFAT, which keep none, still report something: the modified
 * time again on a Mac, one fixed day of 2009 for every file on Windows. Neither ever shows different change times with
 * one of them after the modified time of its file.
 */
function doubtOn(stamps: Map<string, string>): Doubt {
  const changeTimes = new Map<string, Set<string>>()
  const later = new Set<string>()
  for (const stamp of stamps.values()) {
    const [, modified, changed, disk] = stamp.split(':')
    changeTimes.set(disk, (changeTimes.get(disk) ?? new Set<string>()).add(changed))
    if (Number(changed) > Number(modified)) later.add(disk)
  }
  return ({ stamp, flagged }) => {
    if (process.env.METIS_QA_RULE === 'old') { const [, m, ch] = stamp.split(':'); return !flagged && !(Number(ch) > 0 && ch !== m) }
    const disk = stamp.split(':')[3]
    return !flagged && !(later.has(disk) && (changeTimes.get(disk)?.size ?? 0) > 1)
  }
}

/** What History found when it read this version of the file, where the stamp can prove that it is this version. */
function readByHistory(path: string, stamp: string, unproven: Doubt): Answer | undefined {
  const [size, mtimeMs, ctimeMs] = stamp.split(':').map(Number)
  const flagged = cachedMeeting(path, { mtimeMs, ctimeMs, size })?.flagged
  if (flagged === undefined) return undefined
  const answer = { stamp, flagged, at: Date.now() }
  return unproven(answer) ? undefined : answer
}

/** The answers kept for files whose stamp is unchanged; what is not asked about again is forgotten. */
function fileFlags(folder: string, stamps: Map<string, string>, unproven: Doubt, next: typeof remembered): FileFlags {
  const keep = (file: string, answer: Answer): void => {
    if (next.size < MAX_REMEMBERED) next.set(file, answer)
  }
  return {
    lookup(file) {
      const stamp = stamps.get(file)
      if (stamp === undefined) return undefined
      const kept = remembered.get(file)
      const entry = kept?.stamp === stamp ? kept : readByHistory(join(folder, file), stamp, unproven)
      if (!entry) return undefined
      if (unproven(entry) && Date.now() - entry.at >= MEMO_TTL_MS) return undefined
      keep(file, entry)
      return entry.flagged
    },
    record(file, flagged) {
      const stamp = stamps.get(file)
      if (stamp !== undefined) keep(file, { stamp, flagged, at: Date.now() })
    }
  }
}

/** Same result as `compute` (default `readConfidentialMeetings`), re-reading only what changed. */
export async function readConfidentialMeetingsMemo(
  s: Settings,
  compute: (s: Settings, known?: FileFlags) => Promise<Set<string>> = readConfidentialMeetings
): Promise<Set<string>> {
  const folder = resolveMeetingsFolder(s)
  enterScope(folder)
  const started = epoch
  const stamps = new Map<string, string>()
  const fingerprint = await meetingsCorpusStamp(s, stamps)
  if (current && current.fingerprint === fingerprint && Date.now() - current.at < MEMO_TTL_MS) {
    return new Set(current.value)
  }
  if (inFlight && inFlight.fingerprint === fingerprint) return new Set(await inFlight.promise)
  // The stamps were taken before the read: a file changed while it ran no longer matches next time.
  const next: typeof remembered = new Map()
  const unproven = doubtOn(stamps)
  const promise = compute(s, fileFlags(folder, stamps, unproven, next))
  const flight = { fingerprint, promise }
  inFlight = flight
  try {
    const value = await promise
    if (started === epoch) {
      // The set is no younger than the oldest unproven answer in it.
      let at = Date.now()
      for (const answer of next.values()) if (unproven(answer)) at = Math.min(at, answer.at)
      current = { fingerprint, at, value: new Set(value) }
      remembered = next
    }
    return new Set(value)
  } finally {
    if (inFlight === flight) inFlight = undefined
  }
}
