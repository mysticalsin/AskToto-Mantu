/**
 * CAP-41 second-brain inbox writer: files one delivered notes package as a markdown note in the user's meetings root
 * (the same synced folder `saveNote` and `saveMeeting` write into, so Dust and the other brain readers see it), under
 * `Inbox/`. It uses the existing atomic, encryption-aware `writeSaved` and the resolved meetings folder; it never
 * touches a path outside that root. The file name is derived from the package id, which is what makes a re-pull
 * idempotent: an existing file means "already filed".
 */
import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { MEETING_PACKAGE_ID, type MeetingPackage } from '@shared/meeting-participant/package'
import { ensureMeetingsFolder, writeSaved } from '../../transcripts'

export const INBOX_DIR = 'Inbox'

/** What the service needs from a destination. `write` throws on any failure so the package is never acked. */
export interface InboxWriter {
  has(packageId: string): Promise<boolean>
  write(pkg: MeetingPackage): Promise<void>
}

export function inboxFileName(packageId: string): string {
  if (!MEETING_PACKAGE_ID.test(packageId)) throw new Error('invalid package id')
  return `participant-notes-${packageId}.md`
}

/** A markdown note with frontmatter the other readers already understand. Title is quoted as a YAML scalar. */
export function renderInboxNote(pkg: MeetingPackage): string {
  const date = pkg.endedAt !== null ? new Date(pkg.endedAt).toISOString() : null
  return [
    '---',
    'type: meeting-notes',
    'source: Métis meeting participant',
    `title: ${JSON.stringify(pkg.title)}`,
    ...(date ? [`date: ${date}`] : []),
    'status: inbox',
    '---',
    '',
    pkg.markdown.endsWith('\n') ? pkg.markdown : `${pkg.markdown}\n`
  ].join('\n')
}

export function createMeetingsInbox(getSettings: () => Settings): InboxWriter {
  const fileFor = (packageId: string): { dir: string; file: string } => {
    const root = ensureMeetingsFolder(getSettings())
    const dir = join(root, INBOX_DIR)
    return { dir, file: join(dir, inboxFileName(packageId)) }
  }
  return {
    async has(packageId) {
      try {
        await access(fileFor(packageId).file)
        return true
      } catch {
        return false
      }
    },
    async write(pkg) {
      const { dir, file } = fileFor(pkg.packageId)
      // Write-once: a note that is already there is the user's (they may have edited or moved on from it).
      if (
        await access(file).then(
          () => true,
          () => false
        )
      )
        return
      await mkdir(dir, { recursive: true })
      await writeSaved(file, renderInboxNote(pkg), getSettings().encryptTranscripts)
    }
  }
}
