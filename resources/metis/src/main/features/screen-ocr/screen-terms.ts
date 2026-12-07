/** A few distinctive words from recent on-device text, for the coach. Secrets-shaped tokens are dropped. */

const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'have', 'been', 'were', 'will', 'into',
  'about', 'text', 'visible', 'screen', 'user', 'while', 'dans', 'pour', 'avec', 'cette', 'vous', 'plus',
  'leur', 'aux', 'des', 'les', 'une', 'que', 'qui'
])

export function screenTerms(
  snaps: readonly { text: string; capturedAt: number }[],
  now: number,
  opts: { maxTerms?: number; maxAgeMs?: number } = {}
): string[] {
  const maxTerms = opts.maxTerms ?? 6
  const maxAgeMs = opts.maxAgeMs ?? 60_000
  const counts = new Map<string, number>()
  for (const snap of snaps) {
    if (now - snap.capturedAt > maxAgeMs) continue
    const chunks = snap.text.normalize('NFKC').toLowerCase().split(/[^a-z0-9@/:.+-]+/)
    for (const chunk of chunks) {
      if (!chunk || /[\d@/:]/.test(chunk)) continue
      for (const token of chunk.match(/[a-z]{4,}/g) ?? []) {
        if (STOP.has(token)) continue
        counts.set(token, (counts.get(token) ?? 0) + 1)
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTerms)
    .map(([word]) => word)
}
