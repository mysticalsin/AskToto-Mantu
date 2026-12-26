/**
 * A saved ask as one history file. The sealed conversation stays where it is; this is a verified copy.
 * Attachment names are display names only. A path never enters the file.
 */
import { parse, readMeetingFields } from '../meetings'

export interface AskTurn {
  seq: number
  role: 'user' | 'assistant'
  text: string
}

export interface AskAttachment {
  name: string
  bytes: number
}

export interface SavedAsk {
  id: string
  updatedAt: number
  turns: readonly AskTurn[]
  attachments: readonly AskAttachment[]
}

const ASK_ID = /^c_[0-9a-f]{32}$/
const MAX_NAME = 120
const MAX_ATTACHMENTS = 10
const TITLE_MAX = 80

export function isAskId(id: string): boolean {
  return ASK_ID.test(id)
}

export function askFileName(id: string): string | null {
  return isAskId(id) ? `ask-${id}.md` : null
}

/** Basename only. Empty, `.`, `..`, controls and over-long names are omitted, not stored. */
export function safeAttachmentName(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? ''
  const name = base.trim()
  if (!name || name === '.' || name === '..' || name.length > MAX_NAME) return null
  if (/[\u0000-\u001f]/.test(name)) return null
  return name
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function titleOf(turns: readonly AskTurn[]): string {
  const first = turns.find((turn) => turn.role === 'user')?.text ?? ''
  const line = first.replace(/\s+/g, ' ').trim()
  return (line || 'Ask').slice(0, TITLE_MAX)
}

export function normalizeAsk(ask: SavedAsk): SavedAsk | null {
  if (!isAskId(ask.id) || !Number.isInteger(ask.updatedAt) || ask.updatedAt < 0) return null
  const turns: AskTurn[] = []
  for (const turn of ask.turns) {
    if (!turn || (turn.role !== 'user' && turn.role !== 'assistant')) return null
    if (!Number.isInteger(turn.seq) || turn.seq < 1 || typeof turn.text !== 'string') return null
    turns.push({ seq: turn.seq, role: turn.role, text: turn.text })
  }
  turns.sort((a, b) => a.seq - b.seq)
  const attachments: AskAttachment[] = []
  for (const item of ask.attachments) {
    if (!item || typeof item.name !== 'string') continue
    const name = safeAttachmentName(item.name)
    if (!name || !Number.isInteger(item.bytes) || item.bytes < 0) continue
    if (attachments.length >= MAX_ATTACHMENTS) break
    attachments.push({ name, bytes: item.bytes })
  }
  return { id: ask.id, updatedAt: ask.updatedAt, turns, attachments }
}

/** Null when the ask cannot be copied without dropping or inventing a turn. Empty turns still copy. */
export function askHistoryDocument(ask: SavedAsk): string | null {
  const clean = normalizeAsk(ask)
  if (!clean) return null
  const payload = JSON.stringify({ turns: clean.turns, attachments: clean.attachments })
  const date = new Date(clean.updatedAt).toISOString()
  return [
    '---',
    'type: ask',
    `conversation_id: ${clean.id}`,
    `title: ${quote(titleOf(clean.turns))}`,
    `date: ${quote(date)}`,
    'mode: ask',
    'duration_min: 0',
    `turn_count: ${clean.turns.length}`,
    `attachment_count: ${clean.attachments.length}`,
    '---',
    '',
    payload,
    ''
  ].join('\n')
}

export function parseAskDocument(text: string): SavedAsk | null {
  const doc = parse(text)
  if (!doc) return null
  const fields = readMeetingFields(text)
  if (fields.type !== 'ask' || !isAskId(fields.conversation_id ?? '')) return null
  const updatedAt = Date.parse(fields.date ?? '')
  if (!Number.isInteger(updatedAt) || updatedAt < 0) return null
  let payload: { turns?: AskTurn[]; attachments?: AskAttachment[] }
  try {
    payload = JSON.parse(doc.body.trim()) as { turns?: AskTurn[]; attachments?: AskAttachment[] }
  } catch {
    return null
  }
  if (!payload || !Array.isArray(payload.turns) || !Array.isArray(payload.attachments)) return null
  return normalizeAsk({
    id: fields.conversation_id,
    updatedAt,
    turns: payload.turns,
    attachments: payload.attachments
  })
}

export function askHistoryVerified(text: string, ask: SavedAsk): boolean {
  const expected = normalizeAsk(ask)
  const parsed = parseAskDocument(text)
  if (!expected || !parsed) return false
  return JSON.stringify(expected) === JSON.stringify(parsed)
}

/** Names shown on the history row. Read from the JSON body so a comma inside a name stays one name. */
export function attachmentTopics(text: string): string[] {
  return parseAskDocument(text)?.attachments.map((item) => item.name) ?? []
}

/** Words a history search may match. JSON keys and any stored name that failed the path check stay out. */
export function askSearchText(text: string): string {
  const ask = parseAskDocument(text)
  if (!ask) return ''
  return [...ask.turns.map((turn) => turn.text), ...ask.attachments.map((item) => item.name)].join('\n')
}
