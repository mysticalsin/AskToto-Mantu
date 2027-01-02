/**
 * An account lists its people and deals by display name (older files by slug); entity files are named by slug,
 * which stays the same after a rename. Resolve each entry before loading it.
 */
import type { readAliasMap } from './corrections'
import { slugify } from './entity-values'

/** The entity file a stored member name points at: an old or current name of an entry, else the name's own slug. */
export function memberSlug(aliasMap: ReturnType<typeof readAliasMap>, kind: 'person' | 'deal', name: string): string {
  const hit = aliasMap.get(slugify(name))
  return hit && hit.kind === kind ? hit.id : slugify(name)
}

export async function loadMembers<T>(
  values: readonly string[],
  kind: 'person' | 'deal',
  aliasMap: ReturnType<typeof readAliasMap>,
  load: (slug: string) => Promise<T | null>
): Promise<T[]> {
  const slugs = [...new Set(values.map((value) => memberSlug(aliasMap, kind, value)))]
  const loaded = await Promise.all(slugs.map(load))
  return loaded.filter((entity): entity is Awaited<T> & T => entity !== null)
}
