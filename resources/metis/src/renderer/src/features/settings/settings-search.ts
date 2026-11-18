/** The one tab a search leaves, or null when none or several match (the person then picks from the results). */
export function soleMatchId<T extends { id: string }>(matches: readonly T[]): T['id'] | null {
  return matches.length === 1 ? matches[0].id : null
}
