/**
 * In-conversation address clues for Tony's two-clue speaker rule.
 * A greeting such as "Hi Tony" is one clue. It is independent of a Teams voice tag.
 * Generic greetings and a one-letter token are not names.
 */

const ADDRESS_RE = /(?:^|[\s.!?])(?:hi|hey|hello)\b[,!]?\s+([\p{L}][\p{L}'-]*)/giu

const NOT_A_NAME = new Set(['there', 'everyone', 'all', 'team', 'folks', 'guys', 'you', 'friend', 'friends'])

/** Lowercased name tokens addressed in one utterance. Not a confirmation by themselves. */
export function addressedNameTokens(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(ADDRESS_RE)) {
    const token = match[1]?.trim().toLowerCase() ?? ''
    if (token.length < 2 || NOT_A_NAME.has(token)) continue
    found.push(token)
  }
  return found
}

/** Every addressed token in the local transcript, lowercased. Teams cue text is not scanned. */
export function addressedNamesInLines(lines: readonly { text: string }[]): Set<string> {
  const found = new Set<string>()
  for (const line of lines) {
    for (const token of addressedNameTokens(line.text)) found.add(token)
  }
  return found
}

/**
 * A Teams display name agrees with an address when the address is the full name or one of its words.
 * Comparison is case-insensitive. "Hi Tony" agrees with "Tony Almeida". "Hi Al" does not agree with "Alice".
 */
export function teamsNameAgreesWithAddress(teamsName: string, addressed: ReadonlySet<string>): boolean {
  const parts = teamsName.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (parts.length === 0 || addressed.size === 0) return false
  const full = parts.join(' ')
  for (const token of addressed) {
    if (token === full || parts.includes(token)) return true
  }
  return false
}
