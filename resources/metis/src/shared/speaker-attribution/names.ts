import { isReservedSpeakerName } from '../speaker-names'

const CHROME = new Set([
  'mute',
  'unmute',
  'leave',
  'chat',
  'share',
  'share screen',
  'participants',
  'people',
  'reactions',
  'more',
  'more actions',
  'stop video',
  'start video',
  'video',
  'camera',
  'mic',
  'microphone',
  'captions',
  'caption',
  'show captions',
  'hide captions',
  'live captions',
  'transcript',
  'live transcript',
  'recording',
  'record',
  'zoom',
  'zoom meeting',
  'teams',
  'microsoft teams',
  'meet',
  'google meet',
  'hand',
  'raise hand',
  'lower hand',
  'security',
  'view',
  'gallery',
  'speaker',
  'speakers',
  'settings',
  'audio',
  'invite',
  'copy',
  'copy link',
  'link',
  'waiting room',
  'breakout',
  'apps',
  'whiteboard',
  'note',
  'notes',
  'you',
  'them',
  'unknown',
  'host',
  'guest',
  'presenter',
  'attendee',
  'attendees',
  'react',
  'background',
  'effects',
  'filters',
  'leave meeting',
  'end meeting',
  'reduced motion',
  'prefers reduced motion',
  'prefers-reduced-motion'
])

/** Strip controls and collapse whitespace. Does not decide whether the text is a person. */
export function cleanSpeakerText(raw: unknown, max = 80): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

export function foldSpeakerName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

function digitCount(name: string): number {
  return (name.match(/\d/g) ?? []).length
}

/** True when every token of the shorter name sits in the longer one, and a single token is the given name. */
export function rosterMatches(name: string, roster: readonly string[]): boolean {
  if (roster.length === 0) return true
  const left = foldSpeakerName(name).split(' ').filter(Boolean)
  if (left.length === 0) return false
  for (const entry of roster) {
    const right = foldSpeakerName(entry).split(' ').filter(Boolean)
    if (right.length === 0) continue
    if (left.join(' ') === right.join(' ')) return true
    const shorter = left.length <= right.length ? left : right
    const longer = left.length <= right.length ? right : left
    if (shorter.length === 1) {
      if (shorter[0] === longer[0]) return true
      continue
    }
    if (shorter.every((token) => longer.includes(token))) return true
  }
  return false
}

export function namesMatch(a: string, b: string): boolean {
  return foldSpeakerName(a) === foldSpeakerName(b)
}

/**
 * A display name safe to put on a transcript line.
 * `requireTwoTokens` is for a bare `Name: words` line outside a captions region, where one word
 * ("Note") is usually chrome rather than a person.
 */
export function acceptSpeakerName(
  raw: unknown,
  roster: readonly string[],
  requireTwoTokens = false
): string | null {
  const name = cleanSpeakerText(raw, 80)
  if (name.length < 2 || name.length > 80) return null
  if (!/\p{L}/u.test(name)) return null
  if (name.includes('@')) return null
  if (digitCount(name) >= 6) return null
  if (isReservedSpeakerName(name)) return null
  const folded = foldSpeakerName(name)
  if (CHROME.has(folded)) return null
  if (/^(zoom meeting|microsoft teams|google meet)$/i.test(name)) return null
  const tokens = folded.split(' ').filter(Boolean)
  if (requireTwoTokens && tokens.length < 2) {
    const listed = roster.some((entry) => foldSpeakerName(entry) === folded)
    if (!listed) return null
  }
  if (!rosterMatches(name, roster)) return null
  return name
}
