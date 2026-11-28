/**
 * In-memory attendee display names for on-device ASR biasing.
 * No disk, no network, no logs. Names never enter persisted calendar objects or IPC payloads.
 */
import type { AsrVocabularyProvider } from '@shared/asr-vocabulary'

const PAST_MS = 15 * 60_000
const FUTURE_MS = 60 * 60_000
const KEEP_AFTER_END_MS = 15 * 60_000
const MAX_NAMES = 40
const MAX_NAME = 64

interface VocabDeps {
  requireAuth: () => boolean
  getSettings: () => { asrEntityBias?: boolean }
  now: () => number
  /** Stable id for the signed-in account. A change drops the previous account's names. */
  accountKey: () => string
}

interface CachedName {
  name: string
  key: string
  expiresAt: number
}

let deps: VocabDeps = {
  requireAuth: () => false,
  getSettings: () => ({ asrEntityBias: false }),
  now: () => Date.now(),
  accountKey: () => ''
}

let cached: CachedName[] = []
let snapshotAccount: string | null = null

export function configureCalendarVocabulary(next: Partial<VocabDeps>): void {
  deps = { ...deps, ...next }
}

export function clearCalendarVocabulary(): void {
  cached = []
  snapshotAccount = null
}

/** Empty string is a valid key. Null means the account cannot be identified, so names must not be kept. */
function readAccountKey(): string | null {
  try {
    const key = deps.accountKey()
    return typeof key === 'string' ? key : null
  } catch {
    return null
  }
}

/** Strip emails, parenthetical tags, controls, and punctuation. Null when nothing speakable remains. */
export function sanitizeAttendeeDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let text = raw.replace(/<[^>]*>/g, ' ')
  text = text.replace(/[\u0000-\u001f\u007f]/g, '')
  text = text.replace(/\([^)]*\)/g, ' ')
  const kept: string[] = []
  for (const token of text.split(/\s+/)) {
    if (!token || token.includes('@')) continue
    const cleaned = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    if (cleaned) kept.push(cleaned)
  }
  const name = kept.join(' ')
  if (name.length < 2 || name.length > MAX_NAME) return null
  if (!/\p{L}/u.test(name)) return null
  return name
}

function foldKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function instantOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || !value.trim()) return Number.NaN
  const trimmed = value.trim()
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed)) return Date.parse(trimmed)
  return Date.parse(`${trimmed}Z`)
}

function eventBounds(event: Record<string, unknown>): { start: number; end: number } {
  const start = typeof event.startMs === 'number' ? event.startMs : instantOf(nested(event.start, 'dateTime'))
  const end = typeof event.endMs === 'number' ? event.endMs : instantOf(nested(event.end, 'dateTime'))
  return { start, end }
}

function nested(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined
  return (value as Record<string, unknown>)[key]
}

function sensitivityOf(event: Record<string, unknown>): string {
  return typeof event.sensitivity === 'string' ? event.sensitivity.trim().toLowerCase() : ''
}

function offCalendar(event: Record<string, unknown>): boolean {
  if (event.isCancelled === true) return true
  const response = nested(event.responseStatus, 'response')
  return typeof response === 'string' && response.trim().toLowerCase() === 'declined'
}

function inActiveWindow(start: number, end: number, now: number): boolean {
  return start <= now + FUTURE_MS && end >= now - PAST_MS
}

function prune(now: number): void {
  cached = cached.filter((entry) => now < entry.expiresAt)
}

function namesFrom(events: readonly unknown[], now: number): CachedName[] {
  const next: CachedName[] = []
  const index = new Map<string, number>()
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue
    const event = raw as Record<string, unknown>
    if (offCalendar(event)) continue
    const sensitivity = sensitivityOf(event)
    if (sensitivity === 'private' || sensitivity === 'confidential') continue
    const { start, end } = eventBounds(event)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (!inActiveWindow(start, end, now)) continue
    const expiresAt = end + KEEP_AFTER_END_MS
    if (!(now < expiresAt)) continue
    const attendees = Array.isArray(event.attendees) ? event.attendees : []
    for (const attendee of attendees) {
      if (next.length >= MAX_NAMES && index.size >= MAX_NAMES) break
      const record = attendee && typeof attendee === 'object' ? (attendee as Record<string, unknown>) : null
      const email = record ? nested(record.emailAddress, 'name') : undefined
      const name = sanitizeAttendeeDisplayName(email)
      if (!name) continue
      const key = foldKey(name)
      const existing = index.get(key)
      if (existing !== undefined) {
        if (expiresAt > next[existing].expiresAt) next[existing] = { ...next[existing], expiresAt }
        continue
      }
      if (next.length >= MAX_NAMES) continue
      index.set(key, next.length)
      next.push({ name, key, expiresAt })
    }
  }
  return next
}

/** Replace the in-memory snapshot. Raw Graph events stay here; nothing is written or logged. */
export function updateCalendarVocabulary(events: readonly unknown[], now: number): void {
  const key = readAccountKey()
  if (key === null) {
    clearCalendarVocabulary()
    return
  }
  snapshotAccount = key
  cached = namesFrom(Array.isArray(events) ? events : [], now)
}

/**
 * Active names when signed in, entity bias is on, and the snapshot still belongs to this account.
 * Sign-out and an account change drop the cache before the next caller can read it.
 */
export function calendarVocabularyTerms(now: number = deps.now()): string[] {
  prune(now)
  if (deps.requireAuth() !== true) {
    clearCalendarVocabulary()
    return []
  }
  const key = readAccountKey()
  if (key === null || (snapshotAccount !== null && key !== snapshotAccount)) {
    clearCalendarVocabulary()
    return []
  }
  if (deps.getSettings().asrEntityBias === false) return []
  return cached.map((entry) => entry.name)
}

export function installCalendarVocabularyProvider(
  register: (id: string, provider: AsrVocabularyProvider) => void
): void {
  const provider: AsrVocabularyProvider = {
    getTerms: () => calendarVocabularyTerms(deps.now())
  }
  register('calendar-attendees', provider)
}
