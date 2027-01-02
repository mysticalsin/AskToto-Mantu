/** Words of a subject or a question that say nothing about which meeting is meant. */
const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'your',
  'have',
  'about',
  'call',
  'sync',
  'meet',
  'meeting',
  'weekly',
  'daily',
  'monthly',
  'update',
  'check',
  'review',
  'follow',
  'followup',
  'intro',
  'chat',
  'catch',
  'catchup',
  'zoom',
  'teams',
  'google',
  'outlook',
  'invite',
  'when',
  'what',
  'where',
  'who',
  'last',
  'past',
  'did',
  'met'
])

export function normAgendaText(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9@.\-_\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normNameKey(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export function tokenize(raw: string): string[] {
  const cleaned = normNameKey(raw)
  if (!cleaned) return []
  const out: string[] = []
  for (const tok of cleaned.split(' ')) {
    if (tok.length >= 3 && !STOPWORDS.has(tok)) out.push(tok)
  }
  return out
}
