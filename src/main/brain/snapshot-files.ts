/**
 * One cloud-file question about all the files a cold read of the brain opens, before they are asked about one at
 * a time. The answers are cached, so a large library costs a few checks (on Windows each is a PowerShell start)
 * instead of hundreds. It decides nothing: every reader still classifies and reads its own file, and a file that
 * got no answer here is asked about again there. Once per store in a run.
 */
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { hasCachedMeeting } from '../history-cache'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { resolveMeetingsFolder } from '../transcripts'
import { brainDir, brainRelDir } from './brain-root'

const BRAIN_DIRS = ['meetings', join('entities', 'person'), join('entities', 'account'), join('entities', 'deal')]
const asked = new Map<string, Promise<void>>()

export function forgetSnapshotFileQuestions(): void {
  asked.clear()
}

async function ask(s: Settings): Promise<void> {
  const folder = resolveMeetingsFolder(s)
  const gateway = storageAt(folder)
  const root = brainRelDir()
  const namesIn = async (dir: string, ext: string): Promise<string[]> => {
    const listing = await gateway.list(dir)
    return listing.status === 'ok' ? listing.names.filter((n) => n.endsWith(ext)).map((n) => join(dir, n)) : []
  }
  // Meetings History already decoded are answered via readByHistory; uncached ones still join this single check.
  const [meetingFiles, ...brainLists] = await Promise.all([
    namesIn('.', '.md'),
    ...BRAIN_DIRS.map((dir) => namesIn(join(root, dir), '.json'))
  ])
  const uncachedMeetings = meetingFiles.filter((rel) => !hasCachedMeeting(join(folder, rel)))
  const singles = ['index.json', 'graph.json', 'agenda-memory.json'].map((n) => join(root, n))
  await classifyAll(gateway, [...singles, ...brainLists.flat(), ...uncachedMeetings])
}

/** Callers that arrive while the question is on the way share it. A failure is left to the readers. */
export function askAboutSnapshotFiles(s: Settings): Promise<void> {
  let key: string
  try {
    key = brainDir(s)
  } catch {
    return Promise.resolve()
  }
  let pending = asked.get(key)
  if (!pending) {
    pending = ask(s).catch(() => void asked.delete(key))
    asked.set(key, pending)
  }
  return pending
}
