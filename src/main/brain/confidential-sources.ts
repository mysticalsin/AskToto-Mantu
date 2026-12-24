/**
 * Where the confidential set comes from: the names of the owner's saved meetings, and the team meetings that no read
 * can clear. Nothing here holds the main process, and no answer from the disk never passes for "nothing there".
 */
import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type IndexUnavailableCause } from '@shared/brain'
import { hasMeetingFlag, parse } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { mapWithConcurrency } from '../infra/concurrency'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { indexUnavailableMessage } from './index-messages'
import { loadJsonBatch, loadMeetingExtractionSlugs, usableIndexAsync } from './store'

/** The same predicate ingest.ts's isMeetingTranscriptFile applies, so the exclusion set below is keyed
 *  over exactly the files the ingester turns into meetings. */
function isMeetingFileName(f: string): boolean {
  return f.endsWith('.md') && !f.startsWith('.') && f !== 'index.md' && f !== 'README.md'
}

/** No folder: no files. Any other failure throws: files that could not be listed must not pass for none. */
export async function listSavedMeetingFiles(folder: string): Promise<string[]> {
  const listing = await storageAt(folder).list('')
  if (listing.status === 'ok') return listing.names.filter(isMeetingFileName)
  if (listing.status === 'missing') return []
  throw new Error(`The meetings folder could not be listed: ${listing.status}`)
}

/** The namespace ingest.ts files a shared-folder transcript under: `team/<owner>/<file>`, owner being
 *  the shared folder's own name (ingest.ts's backfill scan). That key — never a basename — is what a
 *  team meeting's MeetingRefs and commitments carry, so it is what the exclusion set must contain. */
export const TEAM_KEY_PREFIX = 'team/'

/** The key everything learned from a meeting is filed under: its file name, or the whole key for one from a shared
 *  folder. Its file name alone would name the owner's own meeting of that name. */
export const meetingKeyOf = (source: string): string => (source.startsWith(TEAM_KEY_PREFIX) ? source : basename(source))

function teamMeetingKey(teamFolder: string, file: string): string {
  return `${TEAM_KEY_PREFIX}${basename(teamFolder) || 'team'}/${file}`
}

/** The team keys the brain remembers: from the ingest index, or from the stored meetings when the index cannot be used
 *  here. Read as none, they would let the meetings of an unreachable team folder back into answers and pages. */
export async function rememberedTeamKeys(s: Settings): Promise<string[]> {
  const look = await usableIndexAsync(s)
  const files = 'index' in look ? Object.keys(look.index.ingested) : await storedMeetingFiles(s, look.unavailable)
  return files.filter((key) => key.startsWith(TEAM_KEY_PREFIX))
}

/** The file each stored meeting was read from. Throws when one of them gives no answer: its file stays unknown. */
async function storedMeetingFiles(s: Settings, cause: IndexUnavailableCause): Promise<string[]> {
  const slugs = await loadMeetingExtractionSlugs(s)
  const rels = slugs?.map((slug) => join('meetings', `${slug}.json`)) ?? []
  const stored = await loadJsonBatch(s, rels, (v) => MeetingExtractionSchema.parse(v))
  const files = stored.flatMap((meeting) => (meeting ? [meeting.source_file] : []))
  // The message the status gives too: with it the page offers what can be done about the index.
  if (!slugs || files.length < slugs.length) throw new Error(indexUnavailableMessage(cause))
  return files
}

/** How much of a team transcript decides its confidential flag. Frontmatter sits at byte 0 and is a handful of
 *  short lines; 8 KiB is orders of magnitude more than any Métis file writes. */
const FRONTMATTER_HEAD_BYTES = 8192
const TEAM_READ_CONCURRENCY = 8

/** True only when the head of this file is plain text with a COMPLETE leading frontmatter block that carries no
 *  `confidential: true`. No closing `---` in what was read is unknown, and so is an envelope under the teammate's own
 *  key: both stay excluded. So does a file the gateway gives up waiting for, or will not read (cloud-only). */
async function clearedByHead(teamFolder: string, file: string): Promise<boolean> {
  const maxBytes = getMeetingSpeechReadLimitBytes()
  const read = await storageAt(teamFolder).read(file, maxBytes ? { maxBytes } : {})
  if (read.status !== 'ok') return false
  const head = read.bytes.subarray(0, FRONTMATTER_HEAD_BYTES).toString('utf8')
  return parse(head) !== null && !hasMeetingFlag(head, 'confidential')
}

/** The team-folder half of the exclusion set.
 *
 *  A teammate's transcript is ingested under `team/<owner>/<file>` (see TEAM_KEY_PREFIX), so the
 *  basename scan of the user's OWN folder can never exclude one — its refs and commitments carry the
 *  namespaced key. Same fail-closed rule as MQA-074/MQA-077, widened to the folder itself: a share is far
 *  likelier to be gone (revoked, offline, not yet synced) than the user's own folder, while the refs
 *  ingested from it persist in `.brain` regardless. So a team meeting publishes ONLY when its file is
 *  read here and proves it carries no `confidential: true`; an unreadable file, an unreachable folder, or
 *  a key we only know from the ingest index all stay excluded. The ingest index is what makes an
 *  unreachable share fail closed — it remembers every team key ever ingested when the folder is no longer
 *  there to enumerate. */
export async function addConfidentialTeamMeetings(s: Settings, out: Set<string>): Promise<void> {
  const known = new Set<string>()
  const cleared = new Set<string>()
  for (const teamFolder of s.teamTranscriptFolders ?? []) {
    if (!teamFolder) continue
    const listing = await storageAt(teamFolder).list('')
    if (listing.status !== 'ok') continue // unreachable share: its keys stay excluded via the ingest index below
    const files = listing.names.filter(isMeetingFileName)
    await classifyAll(storageAt(teamFolder), files) // one cloud check for the folder instead of one per file
    await mapWithConcurrency(files, TEAM_READ_CONCURRENCY, async (f) => {
      const key = teamMeetingKey(teamFolder, f)
      known.add(key)
      if (await clearedByHead(teamFolder, f)) cleared.add(key)
    })
  }
  for (const key of await rememberedTeamKeys(s)) known.add(key)
  for (const key of known) if (!cleared.has(key)) out.add(key)
}
