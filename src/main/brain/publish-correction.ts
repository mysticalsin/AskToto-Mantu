import { basename } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { EntityKind } from '@shared/brain'
import { AliasMapUnavailableError, loadAliasMap } from './alias-map-load'
import { publishEntity, publishIndexes, publishMeetingCard, readConfidentialMeetings } from './publish'
import { listEntities, readAccount, readDeal, readMeetingExtraction, readPerson, slugify } from './store'

// Stored records, the user's own entry too, so that publishEntity can remove its page.
const READ = { person: readPerson, account: readAccount, deal: readDeal }
const KINDS = ['person', 'account', 'deal'] as const

// One run at a time, so an older run never writes over what a later correction published.
let tail: Promise<unknown> = Promise.resolve()

/** After a rename, merge or unmerge: every page and card that can print these records' names or link to them. */
export function publishRenamed(s: Settings, kind: EntityKind, ids: string[]): Promise<void> {
  const run = tail.then(() => publishAround(s, kind, ids))
  tail = run.catch(() => undefined)
  return run
}

async function publishAround(s: Settings, kind: EntityKind, ids: string[]): Promise<void> {
  if (!s.publishBrainPages) return
  const files = new Set<string>()
  for (const id of ids) {
    for (const m of READ[kind](s, id)?.meetings ?? []) files.add(m.file)
    // A promise can name someone on a meeting their own list lacks.
    if (kind === 'person') for (const c of readPerson(s, id)?.commitments ?? []) files.add(c.meeting)
  }
  const confidential = await readConfidentialMeetings(s)
  const aliases = await loadAliasMap(s).catch(() => null)
  for (const other of KINDS) {
    for (const id of listEntities(s, other)) {
      const shares = READ[other](s, id)?.meetings.some((m) => files.has(m.file))
      if (shares || (other === kind && ids.includes(id))) await publishEntity(s, other, id, confidential, aliases)
    }
  }
  let unwritten = false
  for (const file of files) {
    // As publishAll does: a meeting with no reading to go by keeps the card it has.
    if (!readMeetingExtraction(s, slugify(basename(file)))) continue
    if (!(await publishMeetingCard(s, file, confidential, aliases))) unwritten = true
  }
  await publishIndexes(s, confidential)
  if (unwritten && !aliases) throw new AliasMapUnavailableError()
}
