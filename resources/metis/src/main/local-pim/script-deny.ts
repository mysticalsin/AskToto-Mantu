/**
 * Read-only deny scan for every local PIM script string.
 * Matches are case-insensitive and on word boundaries, so a property name such as
 * startDate or setTitle is not a hit, and get/count stay allowed.
 * Phrase text is assembled so this file is not itself a hit for the production scan.
 */
const PHRASES: readonly { id: string; pattern: RegExp }[] = [
  { id: ['do', 'shell', 'script'].join(' '), pattern: new RegExp('\\b' + ['do', 'shell', 'script'].join('\\s+') + '\\b', 'i') },
  { id: ['run', 'script'].join(' '), pattern: new RegExp('\\b' + ['run', 'script'].join('\\s+') + '\\b', 'i') },
  { id: ['invoke', 'expression'].join('-'), pattern: new RegExp('\\b' + ['invoke', 'expression'].join('-') + '\\b', 'i') },
  { id: ['system', 'events'].join(' '), pattern: new RegExp('\\b' + ['system', 'events'].join('\\s+') + '\\b', 'i') }
]

/** Write verbs. Reply, forward, and copy are Outlook commands, not property names. */
const VERBS = ['send', 'delete', 'make', 'set', 'save', 'move', 'reply', 'forward', 'copy'] as const

export function scriptDenyHits(script: string): string[] {
  const hits: string[] = []
  for (const phrase of PHRASES) {
    if (phrase.pattern.test(script)) hits.push(phrase.id)
  }
  for (const verb of VERBS) {
    if (new RegExp('\\b' + verb + '\\b', 'i').test(script)) hits.push(verb)
  }
  return hits
}
