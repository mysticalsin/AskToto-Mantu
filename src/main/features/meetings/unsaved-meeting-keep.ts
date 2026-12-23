import { copyFile, mkdir, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { resolveMeetingsFolder } from '../../infra/storage/paths'
import { isOpenAccountName, settledMark } from '../../memory-partition/item-owner'
import { ensureMeetingsFolder, writeSaved } from '../../transcripts'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { keptMeetingPath, keptMeetingsDir } from './kept-meeting-path'
import { renderMeetingTranscriptAsync } from './meeting-speech'
import { cleanTitle } from './transcript-document-format'

/** Keeps an autosave-shaped copy, so launch recovery treats it like any other unfinished meeting. Never throws:
 *  the person is already being told the save failed, and that error must not be replaced by this one. */
export async function keepUnsavedMeeting(settings: Settings, m: SaveMeeting): Promise<void> {
  try {
    // A summary-only policy keeps no raw speech anywhere.
    if (isSummaryOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? settings))) return
    const title = cleanTitle(m.title) || `${m.mode} meeting`
    const transcript = await renderMeetingTranscriptAsync(m.lines)
    await settledMark() // the file name carries the account
    await mkdir(keptMeetingsDir(), { recursive: true })
    await writeSaved(
      keptMeetingPath(m.startedAt),
      buildDraftTranscriptDocument(m, m.startedAt, title, transcript),
      settings.encryptTranscripts
    )
  } catch {
    /* nothing more can be kept */
  }
}

/** Moves kept meetings into the meetings folder, byte for byte. A copy the folder still refuses stays. */
export async function restoreKeptMeetings(settings: Settings): Promise<void> {
  const dir = keptMeetingsDir()
  await settledMark()
  // Another account's copy waits for that account: the folder open now may be someone else's.
  const names = (await readdir(dir).catch((): string[] => [])).filter(isOpenAccountName)
  if (!names.length) return
  ensureMeetingsFolder(settings)
  const folder = resolveMeetingsFolder(settings)
  for (const name of names) {
    if (!name.startsWith('.autosave-draft-') || !name.endsWith('.md')) continue
    const target = join(folder, name)
    const partial = `${target}.part`
    try {
      await copyFile(join(dir, name), partial)
      await rename(partial, target)
      await unlink(join(dir, name))
    } catch {
      await unlink(partial).catch(() => undefined)
    }
  }
}
