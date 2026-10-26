import { parse } from './meeting-document'
import { REVISION_SCHEMA } from './transcript-checkpoint'

const IDENTITY_KEYS = new Map([
  ['type', 'type'],
  ['date', 'date'],
  ['transcriptrevision', 'transcriptRevision'],
  ['revisionschema', 'revisionSchema']
])

/** Reads only plain or well-formed double-quoted identity scalars from their original frontmatter text. */
function readIdentityScalar(raw: string): string | null {
  const value = raw.trim()
  const quoted = /^"((?:[^"\\]|\\["\\])*)"$/.exec(value)
  if (quoted) return quoted[1].replace(/\\(["\\])/g, '$1')
  if (value === '' || /[\[\]{}"'`]/.test(value)) return null
  return value
}

/** Whether decoded saved bytes still belong to the meeting and revision named by a durable receipt. */
export function matchesSavedReceiptIdentity(text: string, meetingStartedAt: number, revision: number): boolean {
  if (!Number.isSafeInteger(meetingStartedAt) || !Number.isSafeInteger(revision) || revision < 0) return false
  const document = parse(text)
  if (!document) return false

  const seen = new Map<string, string[]>()
  const rawValues = new Map<string, string>()
  for (const line of document.lines) {
    const match = /^([a-z_]+):\s*(.*)$/i.exec(line)
    if (!match) continue
    const key = match[1].toLowerCase()
    if (!IDENTITY_KEYS.has(key)) continue
    const keys = seen.get(key) ?? []
    keys.push(match[1])
    seen.set(key, keys)
    rawValues.set(key, match[2])
  }

  for (const [key, spelling] of IDENTITY_KEYS) {
    const matches = seen.get(key) ?? []
    if (matches.length > 1 || (matches.length === 1 && matches[0] !== spelling)) return false
  }

  const type = readIdentityScalar(rawValues.get('type') ?? '')
  if (type !== 'meeting-transcript' && type !== 'meeting-summary') return false
  let canonicalDate: string
  try {
    canonicalDate = new Date(meetingStartedAt).toISOString()
  } catch {
    return false
  }
  if (readIdentityScalar(rawValues.get('date') ?? '') !== canonicalDate) return false

  const hasRevision = (seen.get('transcriptrevision')?.length ?? 0) === 1
  const hasSchema = (seen.get('revisionschema')?.length ?? 0) === 1
  if (!hasRevision && !hasSchema) return revision === 0
  if (!hasRevision || !hasSchema) return false

  const rawRevision = readIdentityScalar(rawValues.get('transcriptrevision') ?? '')
  const rawSchema = readIdentityScalar(rawValues.get('revisionschema') ?? '')
  if (!rawRevision || !/^(0|[1-9]\d*)$/.test(rawRevision)) return false
  if (!rawSchema || !/^(0|[1-9]\d*)$/.test(rawSchema)) return false
  const savedRevision = Number(rawRevision)
  const schema = Number(rawSchema)
  return (
    Number.isSafeInteger(savedRevision) &&
    Number.isSafeInteger(schema) &&
    schema === REVISION_SCHEMA &&
    savedRevision === revision
  )
}
