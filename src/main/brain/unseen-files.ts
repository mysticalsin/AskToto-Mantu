/** For a removal: whether a stored file that gave nothing was silent. What is to go may then still be in it. */
import { join } from 'node:path'
import {
  AccountEntitySchema,
  DealEntitySchema,
  MeetingExtractionSchema,
  PersonEntitySchema,
  type EntityKind
} from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { migrateAccount, migrateDeal, migratePerson } from './entity-migrate'
import { loadJsonBatch } from './store'

/** A stored reading or record, and its slug. */
export type StoredFile = readonly ['meeting' | EntityKind, string]

// As store.ts parses them, because loadJsonBatch puts the values into the same cache.
const PARSE = {
  meeting: (v: unknown): unknown => MeetingExtractionSchema.parse(v),
  person: (v: unknown, slug: string): unknown => migratePerson(PersonEntitySchema.parse(v), slug),
  account: (v: unknown, slug: string): unknown => migrateAccount(AccountEntitySchema.parse(v), slug),
  deal: (v: unknown, slug: string): unknown => migrateDeal(DealEntitySchema.parse(v), slug)
}

/**
 * Whether one of these files gives no answer, or does only now: the removal has not seen what it holds. A file that is
 * missing, closed, damaged or merged away has answered.
 */
export async function anyUnseen(s: Settings, files: readonly StoredFile[]): Promise<boolean> {
  const byRel = new Map(
    files.map((file) => [join(file[0] === 'meeting' ? 'meetings' : join('entities', file[0]), `${file[1]}.json`), file])
  )
  let silent = false
  const found = await loadJsonBatch(
    s,
    [...byRel.keys()],
    (v, rel) => {
      const [kind, slug] = byRel.get(rel)!
      return PARSE[kind](v, slug)
    },
    { download: true, unanswered: () => (silent = true) }
  )
  return silent || found.some((value) => value !== null)
}

/** Whether this is a whole record, not a damaged or merged-away one. */
export function isRecord(kind: EntityKind, raw: unknown, slug: string): boolean {
  try {
    PARSE[kind](raw, slug)
    return true
  } catch {
    return false
  }
}
