/** Same normalization as slugify (store.ts), but yields space-joined tokens for boundary-safe matching. */
export function tokenString(text: string): string {
  const norm = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return norm ? ` ${norm} ` : ''
}

/**
 * Does the entity slug appear as a whole-token run in the question? `slug` is hyphen-joined name tokens
 * (from slugify); we rebuild the spaced form and test for it inside the space-padded haystack, so
 * "maria-silva" matches "...spoke to maria silva about..." but not a substring like "-sap-" inside
 * "disappear". Ultra-short single tokens (<4 chars, no space) are skipped — they false-match common words.
 */
export function slugInText(slug: string, haystack: string): boolean {
  const spaced = slug.replace(/-/g, ' ')
  if (spaced.length < 4 && !spaced.includes(' ')) return false
  return haystack.includes(` ${spaced} `)
}
