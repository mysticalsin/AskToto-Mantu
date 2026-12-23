/** Many people pages in one read, as `loadAccountsBatch` reads accounts. */
import { join } from 'node:path'
import { PersonEntitySchema, type PersonEntity } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { migratePerson } from './entity-migrate'
import { loadJsonBatch } from './store'

export async function loadPeopleBatch(settings: Settings, slugs: readonly string[]): Promise<PersonEntity[]> {
  const rels = slugs.map((slug) => join('entities', 'person', `${slug}.json`))
  const slugByRel = new Map(rels.map((rel, i) => [rel, slugs[i] as string]))
  const loaded = await loadJsonBatch(settings, rels, (value, rel) =>
    migratePerson(PersonEntitySchema.parse(value), slugByRel.get(rel) ?? '')
  )
  return loaded.filter((person): person is PersonEntity => person !== null)
}
