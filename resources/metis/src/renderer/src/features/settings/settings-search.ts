/** The one tab a search leaves, or null when none or several match (the person then picks from the results). */
export function soleMatchId<T extends { id: string }>(matches: readonly T[]): T['id'] | null {
  return matches.length === 1 ? matches[0].id : null
}

/** What typing in the search box does: the query stays as typed, and a lone match opens its tab at once. */
export function searchInput<T extends { id: string }>(
  value: string,
  matches: readonly T[]
): { query: string; tab: T['id'] | null } {
  const tab = soleMatchId(matches)
  return { query: tab ? '' : value, tab }
}
