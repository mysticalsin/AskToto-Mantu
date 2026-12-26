import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { TranscriptLine } from '@shared/transcript-line'
import { createDatalessDetector, type ContentPresence } from '../../infra/storage/dataless'
import type { CarefulPassService } from './careful-pass-service'
import { readMeetingFields } from './meeting-document'
import type { MeetingAudioSpool } from './meeting-audio-spool'

/**
 * Launch recovery for temporary meeting audio. A previous process may have closed a spool (Stop, then a crash
 * before the careful pass) or still been recording. The pass runs, and the launch sweep runs only after it, so
 * chunk files are removed after the transcript write. `abandoned` never returns another owner's spool.
 */
export interface MeetingAudioLaunchDeps {
  spool: MeetingAudioSpool
  service: CarefulPassService
  /**
   * Saved meeting and draft basenames. A ready spool resumes when its digest is here, or is rebound
   * when that name is gone.
   */
  files(): Promise<readonly string[]>
  /** A recording spool has no saved file. The draft or meeting whose start time is this one, if it is still there. */
  fileForRecording?(startedAt: number, files: readonly string[]): Promise<string | null>
  /** No saved file. Persist the lines where journal relaunch merges them. False keeps the audio for a retry. */
  saveRecording?(startedAt: number, lines: TranscriptLine[]): Promise<boolean>
}

export async function resumeCrashedMeetingAudio(deps: MeetingAudioLaunchDeps): Promise<void> {
  try {
    const files = await deps.files().catch(() => [])
    const waiting = await deps.spool.abandoned(files)
    for (const item of waiting) {
      const matched = item.file ?? (await deps.fileForRecording?.(item.startedAt, files).catch(() => null)) ?? null
      if (matched) {
        // A promoted draft no longer has the basename the spool was closed onto. Rebind before the pass,
        // and never journal that audio into a second meeting when no file still has this start time.
        if (item.retarget && !(await deps.spool.retarget(item.startedAt, matched))) continue
        await deps.service.schedule(item.startedAt, matched)
        continue
      }
      if (item.retarget || !deps.saveRecording) continue
      const save = deps.saveRecording
      await deps.service.recoverUnsaved(item.startedAt, (lines) => save(item.startedAt, lines))
    }
    await deps.service.idle()
  } catch {
    /* one bad spool must not skip the sweep below */
  } finally {
    await deps.spool.sweep({ previousProcess: true }).catch(() => undefined)
  }
}

export function isMeetingBasename(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 240 &&
    name === basename(name) &&
    name.endsWith('.md') &&
    !name.includes('\0')
  )
}

interface PresenceFile {
  path: string
  mtimeMs: number
  ctimeMs: number
  size: number
}

/** Test seam. Production asks the cloud-placeholder probe and never opens a file it cannot prove is local. */
export type RecordingFilePresence = (file: PresenceFile) => Promise<ContentPresence>

/**
 * Basename whose frontmatter `date` is this meeting. A symlink is not opened. A file the probe cannot prove is
 * on this device is not opened, so a cloud placeholder cannot stall launch. Nothing from the file is logged.
 */
export async function fileForRecordingStart(
  folder: string,
  startedAt: number,
  files: readonly string[],
  presence?: RecordingFilePresence
): Promise<string | null> {
  const candidates: Array<{ file: string; path: string; version: PresenceFile }> = []
  for (const file of files) {
    if (!isMeetingBasename(file)) continue
    const path = join(folder, file)
    const st = await lstat(path).catch(() => null)
    if (!st || !st.isFile() || st.isSymbolicLink()) continue
    candidates.push({
      file,
      path,
      version: { path, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size }
    })
  }
  candidates.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const local = await localPaths(
    candidates.map((candidate) => candidate.version),
    presence
  )
  for (const candidate of candidates) {
    if (!local.has(candidate.path)) continue
    const head = await readHead(candidate.path)
    if (!head) continue
    const at = Date.parse(readMeetingFields(head).date ?? '')
    if (at === startedAt) return candidate.file
  }
  return null
}

async function localPaths(files: readonly PresenceFile[], presence?: RecordingFilePresence): Promise<Set<string>> {
  const local = new Set<string>()
  if (files.length === 0) return local
  if (presence) {
    for (const file of files) {
      const verdict = await presence(file).catch(() => 'unknown' as const)
      if (verdict === 'local') local.add(file.path)
    }
    return local
  }
  const verdicts = await createDatalessDetector().classify(files)
  for (const file of files) {
    if (verdicts.get(file.path) === 'local') local.add(file.path)
  }
  return local
}

async function readHead(path: string): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    const flag = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    handle = await open(path, flag)
    const st = await handle.stat()
    if (!st.isFile()) return null
    const buf = Buffer.alloc(4096)
    const { bytesRead } = await handle.read(buf, 0, 4096, 0)
    return buf.toString('utf8', 0, bytesRead)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export async function meetingBasenames(folder: string | null | undefined): Promise<string[]> {
  if (!folder) return []
  try {
    return (await readdir(folder)).filter(isMeetingBasename).sort()
  } catch {
    return []
  }
}

let crashedAudioRecovery: Promise<void> = Promise.resolve()
let crashedAudioRecoveryWaits = 0

/**
 * Launch draft promotion waits on this promise. The careful pass starts at wiring time; orphan drafts must not be
 * published until that pass has stored the transcript, or a later journal merge finds the meeting already saved.
 */
export function trackCrashedMeetingAudioRecovery(task: Promise<void>): void {
  crashedAudioRecovery = task.then(
    () => undefined,
    () => undefined
  )
}

export function crashedMeetingAudioRecovery(): Promise<void> {
  crashedAudioRecoveryWaits += 1
  return crashedAudioRecovery
}

export function crashedMeetingAudioRecoveryWaits(): number {
  return crashedAudioRecoveryWaits
}

/** Drops a gate left pending by a failed test so the next launch recovery is not stuck. */
export function resetCrashedMeetingAudioRecovery(): void {
  crashedAudioRecovery = Promise.resolve()
  crashedAudioRecoveryWaits = 0
}
