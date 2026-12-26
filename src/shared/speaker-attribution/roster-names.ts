/**
 * Match a meeting-window speaker to the call roster's exact display name.
 * Unknown turns stay "Speaker n". A service-hosted bot does not supply a speaking
 * signal, so a window read is the only reason to pick someone from the roster.
 */

/** A roster display name: letters, no address, short enough to be a label. */
export function cleanRosterDisplayName(raw: string): string | null {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length < 2 || cleaned.length > 80) return null
  if (cleaned.includes('@')) return null
  if (!/\p{L}/u.test(cleaned)) return null
  return cleaned
}

const CHROME = new Set([
  'mute',
  'unmute',
  'you',
  'them',
  'speaker',
  'participants',
  'guest',
  'host',
  'leave',
  'chat'
])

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
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) return null

  // Secondary recovery: when OCR merges adjacent icon/badge noise onto a real tile label
  // (e.g. "# XYwp TSP Par of Sarah Chen" or "LAURENT Marie (External)"), match an exact
  // contiguous 2+ token known roster name inside the cleaned word stream. Requires a single
  // unambiguous roster match so multi-person lines never guess.
  const words = wordTokens(observed)
  if (words.length < 2) return null
  const subHits: string[] = []
  for (const entry of roster) {
    const right = wordTokens(entry)
    if (right.length < 2 || right.length > words.length) continue
    if (containsContiguous(words, right) || (right.length === 2 && containsContiguous(words, [right[1], right[0]]))) {
      subHits.push(entry)
    }
  }
  return subHits.length === 1 ? subHits[0] : null
}

export function labelDiarizedTurn(
  clusterLabel: string,
  windowName: string | null,
  roster: readonly string[]
): string {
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

function wordTokens(raw: string): string[] {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((token) => token.length > 0 && /\p{L}/u.test(token))
}

function containsContiguous(haystack: readonly string[], needle: readonly string[]): boolean {
  const limit = haystack.length - needle.length
  for (let start = 0; start <= limit; start += 1) {
    let matched = true
    for (let i = 0; i < needle.length; i += 1) {
      if (haystack[start + i] !== needle[i]) {
        matched = false
        break
      }
    }
    if (matched) return true
  }
  return false
}
