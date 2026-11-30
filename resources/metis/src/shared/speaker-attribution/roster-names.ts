/**
 * Match a meeting-window speaker to the call roster's exact display name.
 * Unknown turns stay "Speaker n". A service-hosted bot does not supply a speaking
 * signal, so a window read is the only reason to pick someone from the roster.
 */

/** A roster display name: letters, no address, short enough to be a label. */
export function cleanRosterDisplayName(raw: string): string | null {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 2 || cleaned.length > 80) return null
  if (cleaned.includes('@')) return null
  if (!/\p{L}/u.test(cleaned)) return null
  return cleaned
}

const CHROME = new Set(['mute', 'unmute', 'you', 'them', 'speaker', 'participants', 'guest', 'host', 'leave', 'chat'])

export function canonicalRosterName(observed: string, roster: readonly string[]): string | null {
  const left = tokens(observed)
  if (left.length === 0) return null
  if (left.length === 1 && CHROME.has(left[0])) return null
  const hits: string[] = []
  for (const entry of roster) {
    const right = tokens(entry)
    if (right.length === 0) continue
    if (near(left, right)) hits.push(entry)
  }
  return hits.length === 1 ? hits[0] : null
}

export function labelDiarizedTurn(clusterLabel: string, windowName: string | null, roster: readonly string[]): string {
  const canonical = windowName ? canonicalRosterName(windowName, roster) : null
  if (canonical) return canonical
  return speakerFallback(clusterLabel)
}

export function speakerFallback(clusterLabel: string): string {
  const match = /^Speaker\s+(\d+)$/i.exec(clusterLabel.trim())
  if (match?.[1]) return `Speaker ${match[1]}`
  return 'Speaker 1'
}

function near(left: string[], right: string[]): boolean {
  if (left.join(' ') === right.join(' ')) return true
  if (left[0] !== right[0]) return false
  if (left.length === 1) return left[0].length >= 3 && right.length > 1
  if (left.length > right.length) return false
  const pool = right.slice(1)
  for (const token of left.slice(1)) {
    const index = pool.findIndex(
      (item) => token === item || (token.length === 1 && item.startsWith(token) && item.length > 1)
    )
    if (index < 0) return false
    pool.splice(index, 1)
  }
  return true
}

function tokens(raw: string): string[] {
  return raw
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .filter((token) => token.length > 0)
}

export * from './teams-ring-pixel'
