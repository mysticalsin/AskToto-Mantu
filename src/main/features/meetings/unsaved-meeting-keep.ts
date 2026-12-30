import { copyFile, mkdir, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { renameWhenFree } from '../../infra/storage/durable-write'
import { isErasureFencedName } from '../../memory-partition/erasure-fence'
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

/** The kept copies of the open account. Another account's copy waits for that account. */
export async function keptDraftNames(): Promise<string[]> {
  await settledMark()
  return (await readdir(keptMeetingsDir()).catch((): string[] => [])).filter(isOpenAccountName)
}

/** Moves kept meetings into the meetings folder, byte for byte. A copy the folder still refuses stays. */
export async function restoreKeptMeetings(settings: Settings): Promise<void> {
  const dir = keptMeetingsDir()
  const names = await keptDraftNames()
  if (!names.length) return
  const folder = await ensureMeetingsFolder(settings)
  for (const name of names) {
    if (!name.startsWith('.autosave-draft-') || !name.endsWith('.md')) continue
    const target = join(folder, name)
    const partial = `${target}.part`
    try {
      await copyFile(join(dir, name), partial)
      await renameWhenFree(partial, target, () => {
        if (isErasureFencedName(name)) throw new Error('erased while it waited')
      })
      await unlink(join(dir, name))
    } catch {
      await unlink(partial).catch(() => undefined)
    }
  }
}
