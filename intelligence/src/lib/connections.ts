/**
 * Cross-meeting Connections — concrete Meeting A ↔ Meeting B rows from shared
 * people / accounts / deals / topics (MANTU-INTELLIGENCE.md acceptance #3).
 *
 * Pure + dependency-light: only reads already-extracted entity meeting refs and
 * the meetings feed. Never invents edges from embeddings or similarity scores.
 */
import { slug } from './slug.ts'

export type ConnectionKind = 'person' | 'account' | 'deal' | 'topic'

export interface ConnectionMeetingRef {
  slug: string
  title: string
  date: string
}

export interface SharedLink {
  kind: ConnectionKind
  /** Display name of the shared entity (person/account/deal/topic). */
  via: string
  viaSlug: string
}

export interface MeetingConnection {
  /** Stable id for list keys: the sorted meeting pair. */
  id: string
  /** Everything the two meetings share, people first. */
  shared: SharedLink[]
  a: ConnectionMeetingRef
  b: ConnectionMeetingRef
}

export interface ConnectionsInput {
  people: Array<{
    slug: string
    name: string
    meetings: Array<{ file: string; date: string; title: string }>
  }>
  accounts: Array<{
    slug: string
    name: string
    meetings: Array<{ file: string; date: string; title: string }>
  }>
  deals: Array<{
    bid_id: string
    display_name: string
    meetings: Array<{ file: string; date: string; title: string }>
  }>
  meetings_feed: Array<{
    slug: string
    title24: string
    date: string
    topics: string[]
  }>
}

function meetingKey(fileOrSlug: string): string {
  // Entity meeting refs use source_file; feed rows use slug(source_file). slug() of a slug is itself.
  return slug(fileOrSlug)
}

function resolveMeeting(
  fileOrSlug: string,
  bySlug: Map<string, ConnectionsInput['meetings_feed'][number]>,
  fallbackTitle?: string,
  fallbackDate?: string
): ConnectionMeetingRef | null {
  const key = meetingKey(fileOrSlug)
  const feed = bySlug.get(key)
  if (feed) {
    return { slug: feed.slug, title: feed.title24, date: feed.date }
  }
  const bare = (fallbackTitle || fileOrSlug.split(/[/\\]/).pop() || fileOrSlug)
    .replace(/\.md$/i, '')
    .trim()
  if (!bare) return null
  return { slug: key, title: bare, date: fallbackDate || '' }
}

/**
 * One row per pair of meetings, with everything they share. Newest pair first.
 * `only` (a meeting slug) keeps just that meeting's pairs, without building every other pair.
 */
export function buildMeetingConnections(data: ConnectionsInput, limit = 100, only?: string): MeetingConnection[] {
  const bySlug = new Map(data.meetings_feed.map((m) => [m.slug, m]))
  const pairs = new Map<string, MeetingConnection>()

  const addPair = (
    kind: ConnectionKind,
    via: string,
    viaSlug: string,
    left: { file: string; date: string; title: string },
    right: { file: string; date: string; title: string }
  ): void => {
    const aKey = meetingKey(left.file)
    const bKey = meetingKey(right.file)
    if (aKey === bKey || (only && aKey !== only && bKey !== only)) return
    const id = aKey < bKey ? `${aKey}:${bKey}` : `${bKey}:${aKey}`
    let row = pairs.get(id)
    if (!row) {
      const ma = resolveMeeting(left.file, bySlug, left.title, left.date)
      const mb = resolveMeeting(right.file, bySlug, right.title, right.date)
      if (!ma || !mb) return
      // Chronological display when both dates exist; else keep discovery order.
      const [first, second] = ma.date && mb.date && mb.date < ma.date ? [mb, ma] : [ma, mb]
      row = { id, shared: [], a: first, b: second }
      pairs.set(id, row)
    }
    if (!row.shared.some((x) => x.kind === kind && x.viaSlug === viaSlug)) row.shared.push({ kind, via, viaSlug })
  }

  const expandEntity = (
    kind: ConnectionKind,
    via: string,
    viaSlug: string,
    meetings: Array<{ file: string; date: string; title: string }>
  ): void => {
    const refs = (meetings ?? []).filter((m) => m.file)
    const mine = only ? refs.find((m) => meetingKey(m.file) === only) : undefined
    if (only) {
      if (mine) for (const other of refs) addPair(kind, via, viaSlug, mine, other)
      return
    }
    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        addPair(kind, via, viaSlug, refs[i], refs[j])
      }
    }
  }

  for (const p of data.people) {
    expandEntity('person', p.name, p.slug, p.meetings ?? [])
  }
  for (const a of data.accounts) {
    expandEntity('account', a.name, a.slug, a.meetings ?? [])
  }
  for (const d of data.deals) {
    expandEntity('deal', d.display_name, d.bid_id, d.meetings ?? [])
  }

  const topicToMeetings = new Map<string, ConnectionsInput['meetings_feed']>()
  for (const m of data.meetings_feed) {
    for (const raw of m.topics ?? []) {
      const t = raw.trim()
      if (!t) continue
      const key = t.toLowerCase()
      let list = topicToMeetings.get(key)
      if (!list) {
        list = []
        topicToMeetings.set(key, list)
      }
      list.push(m)
    }
  }
  for (const [topicKey, meetings] of topicToMeetings) {
    if (meetings.length < 2) continue
    const label =
      meetings[0].topics.find((t) => t.trim().toLowerCase() === topicKey)?.trim() || topicKey
    expandEntity(
      'topic',
      label,
      slug(label),
      meetings.map((m) => ({ file: m.slug, date: m.date, title: m.title24 }))
    )
  }

  const newest = (r: MeetingConnection): string => (r.a.date >= r.b.date ? r.a.date : r.b.date)
  return [...pairs.values()]
    .sort((x, y) => newest(y).localeCompare(newest(x)) || x.id.localeCompare(y.id))
    .slice(0, limit)
}

export function connectionKindLabel(kind: ConnectionKind): string {
  return kind
}
