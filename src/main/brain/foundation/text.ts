import { posix } from 'node:path'
import {
  hasMeetingFlag,
  parse,
  readMeetingFields,
  serialize,
  setMeetingField,
  stripMeetingFrontmatter,
  type MeetingDocument
} from '../../features/meetings/meeting-document'

export function yamlQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`
}

export function renderPage(fields: Record<string, string>, body: string): string {
  let doc = parse('---\ntype: "topic"\n---\n')
  if (!doc) return body
  const text = body.endsWith('\n') ? body : `${body}\n`
  return serialize(applyFieldPatch({ ...doc, body: text.startsWith('\n') ? text : `\n${text}` }, fields))
}

function applyFieldPatch(doc: MeetingDocument, fields: Record<string, string>): MeetingDocument {
  let next = doc
  for (const [key, value] of Object.entries(fields)) {
    if (!/^[a-z_]+$/.test(key) || value === '') continue
    next = setMeetingField(next, key, yamlQuote(value))
  }
  return next
}

/** Body after a leading front matter block. The whole text when there is no block. */
export function pageBody(text: string): string {
  const doc = parse(text)
  return doc ? doc.body.replace(/^\r?\n/, '') : text
}

export function frontFields(text: string): Record<string, string> {
  return readMeetingFields(text)
}

/** Sets only the given keys. Every other front matter line stays as it was written. */
export function assignFields(text: string, fields: Record<string, string>): string {
  const doc = parse(text)
  if (!doc) return renderPage(fields, text)
  return serialize(applyFieldPatch(doc, fields))
}

/** Replaces the body and sets only the given keys. Other front matter lines stay. */
export function assignBody(text: string, body: string, fields: Record<string, string> = {}): string {
  const doc = parse(text)
  const normalized = body.endsWith('\n') ? body : `${body}\n`
  const withBreak = normalized.startsWith('\n') ? normalized : `\n${normalized}`
  if (!doc) return renderPage(fields, normalized)
  return serialize(applyFieldPatch({ ...doc, body: withBreak }, fields))
}

const TRANSCRIPT_MARK = '## Transcript'

export function transcriptBody(text: string): string {
  const at = text.indexOf(TRANSCRIPT_MARK)
  if (at < 0) return ''
  const after = text.slice(at + TRANSCRIPT_MARK.length).replace(/^\r?\n/, '')
  const next = after.indexOf('\n## ')
  return (next < 0 ? after : after.slice(0, next)).trim()
}

export function pageIsConfidential(text: string): boolean {
  return hasMeetingFlag(text, 'confidential') || looksConfidential(text)
}

export function pageIsTranscript(rel: string, text: string): boolean {
  const base = rel.split('/').pop() ?? ''
  if (base === 'transcript.md' || /^transcript-\d+\.md$/.test(base)) return true
  return transcriptBody(text).length > 600
}

export interface ParsedPage {
  fields: Record<string, string>
  body: string
  confidential: boolean
}

export function parsePage(text: string): ParsedPage | null {
  const fields = readMeetingFields(text)
  if (!fields.type) return null
  return {
    fields,
    body: stripMeetingFrontmatter(text),
    confidential: fields.confidential === 'true'
  }
}

export function headingTitle(body: string): string {
  for (const line of body.split('\n')) {
    if (line.startsWith('# ')) return line.slice(2).trim()
  }
  return ''
}

export function setSection(body: string, heading: string, lines: string[]): string {
  const title = `## ${heading}`
  const block = [title, ...lines].join('\n').trimEnd()
  const parts = body.split('\n')
  const start = parts.findIndex((line) => line.trim() === title)
  if (start < 0) return `${body.trimEnd()}\n\n${block}\n`
  let end = parts.length
  for (let i = start + 1; i < parts.length; i++) {
    if (parts[i].startsWith('## ')) {
      end = i
      break
    }
  }
  const next = [...parts.slice(0, start), ...block.split('\n'), ...parts.slice(end)]
  return `${next.join('\n').trimEnd()}\n`
}

export function sectionLines(body: string, heading: string): string[] {
  const title = `## ${heading}`
  const parts = body.split('\n')
  const start = parts.findIndex((line) => line.trim() === title)
  if (start < 0) return []
  const lines: string[] = []
  for (let i = start + 1; i < parts.length; i++) {
    if (parts[i].startsWith('## ')) break
    lines.push(parts[i])
  }
  return lines
}

export function markdownTargets(text: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('](', i)
    if (open < 0) break
    const close = text.indexOf(')', open + 2)
    if (close < 0) break
    const target = text.slice(open + 2, close).trim()
    if (target) out.push(target)
    i = close + 1
  }
  return out
}

export function linkBetween(fromRel: string, toRel: string): string {
  let next = posix.relative(posix.dirname(fromRel), toRel)
  if (next === '') next = posix.basename(toRel)
  if (!next.startsWith('.')) next = `./${next}`
  return next
}

function isScheme(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target)
}

function rewritePlain(content: string, fromRel: string, moves: Map<string, string>, toRel: string): string {
  let out = ''
  let i = 0
  while (i < content.length) {
    const open = content.indexOf('](', i)
    if (open < 0) {
      out += content.slice(i)
      break
    }
    const close = content.indexOf(')', open + 2)
    if (close < 0) {
      out += content.slice(open)
      break
    }
    out += content.slice(i, open + 2)
    out += retarget(content.slice(open + 2, close).trim(), fromRel, moves, toRel)
    out += ')'
    i = close + 1
  }
  return out
}

/** Rewrites links outside fenced code. A fence line itself is left unchanged. */
export function rewriteMarkdownLinks(
  content: string,
  fromRel: string,
  moves: Map<string, string>,
  toRel: string
): string {
  const lines = content.split('\n')
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const end = line.endsWith('\r') ? '\r' : ''
    const core = end ? line.slice(0, -1) : line
    if (/^ {0,3}(`{3,}|~{3,})/.test(core)) {
      fence = !fence
      continue
    }
    if (fence) continue
    lines[i] = `${rewritePlain(core, fromRel, moves, toRel)}${end}`
  }
  return lines.join('\n')
}

function retarget(target: string, fromRel: string, moves: Map<string, string>, toRel: string): string {
  const hashAt = target.indexOf('#')
  const cleaned = (hashAt >= 0 ? target.slice(0, hashAt) : target).split('?')[0]
  if (!cleaned || isScheme(cleaned)) return target
  const abs = posix.normalize(posix.join(posix.dirname(fromRel), cleaned))
  const dest = moves.get(abs)
  if (!dest) return target
  const hash = hashAt >= 0 ? target.slice(hashAt) : ''
  return `${linkBetween(toRel, dest)}${hash}`
}

export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 80 ? `${line.slice(0, 77)}...` : line
}

const REFUSAL: { re: RegExp; error: string }[] = [
  { re: /private life/i, error: 'private-life' },
  { re: /\bdiagnosis\b|\bmedical record\b|\bprescription\b/i, error: 'health' },
  { re: /opinion about/i, error: 'opinion' }
]

export function refusalError(text: string): string | null {
  for (const rule of REFUSAL) if (rule.re.test(text)) return rule.error
  return null
}

export function looksConfidential(text: string): boolean {
  return /\b(board|legal|financial|unreleased strategy|hr case)\b/i.test(text)
}
