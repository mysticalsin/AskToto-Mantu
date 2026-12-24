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
function queued(publish: () => Promise<void>): Promise<void> {
  const run = tail.then(publish)
  tail = run.catch(() => undefined)
  return run
}

/** After an outcome, a decision or a settled or rejected promise: the pages of these records. */
export function publishRecords(s: Settings, records: Array<[EntityKind, string]>): Promise<void> {
  return queued(async () => {
    for (const [kind, id] of records) await publishEntity(s, kind, id)
  })
}

/** After a rename, merge or unmerge: every page and card that can print these records' names or link to them. */
export function publishRenamed(s: Settings, kind: EntityKind, ids: readonly string[]): Promise<void> {
  return queued(() => publishAround(s, kind, ids))
}

async function publishAround(s: Settings, kind: EntityKind, ids: readonly string[]): Promise<void> {
  if (!s.publishBrainPages) return
  const files = new Set<string>()
  const names = new Set<string>()
  for (const id of ids) {
    const record = READ[kind](s, id)
    if (record) names.add(record.name)
    for (const m of record?.meetings ?? []) files.add(m.file)
    // A promise can name someone on a meeting their own list lacks.
    if (kind === 'person') for (const c of readPerson(s, id)?.commitments ?? []) files.add(c.meeting)
  }
  const confidential = await readConfidentialMeetings(s)
  const aliases = await loadAliasMap(s).catch(() => null)
  for (const id of ids) await publishEntity(s, kind, id, confidential, aliases) // the page of a merged-away record goes
  for (const other of KINDS) {
    for (const id of listEntities(s, other)) {
      if (other === kind && ids.includes(id)) continue
      const record = READ[other](s, id)
      if (!record) continue
      // A person can belong to the account without ever having met it.
      const shares =
        record.meetings.some((m) => files.has(m.file)) || ('account' in record && names.has(record.account ?? ''))
      if (shares) await publishEntity(s, other, id, confidential, aliases)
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
