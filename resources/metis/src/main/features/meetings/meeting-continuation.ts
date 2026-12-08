/**
 * Pure and async fs/promises helpers to continue an existing completed or
 * interrupted meeting document, append live scratchpad bullet notes, and
 * assemble a fused recap prompt input without ever corrupting frontmatter.
 *
 * Uses `meeting-document.ts` exclusively for frontmatter parsing/serialization
 * to comply with FF-15.
 */
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import type { RecapTemplate } from '@shared/meeting-workflows'
import {
  parseMeetingDocument,
  readMeetingFields,
  serializeMeetingDocument,
  setMeetingField,
  stripMeetingFrontmatter
} from './meeting-document'

export interface ContinuationSegment {
  transcript: string
  scratchpadNotes?: string[]
  durationMin?: number
  continuedAt?: string
}

export interface ContinuationResult {
  document: string
  segmentNumber: number
  totalDurationMin: number | null
}

export interface FusedRecapPromptInput {
  title: string
  segmentCount: number
  scratchpadBullets: string[]
  combinedTranscript: string
  promptText: string
}

function formatDividerTimestamp(iso?: string): string {
  const date = iso ? new Date(iso) : new Date()
  if (Number.isNaN(date.getTime())) return 'Continued'
  const yyyy = date.getUTCFullYear()
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const min = String(date.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`
}

function normalizeBullets(notes: readonly string[]): string[] {
  return notes
    .map((line) => line.trim().replace(/^[-*]\s+/, ''))
    .filter((line) => line.length > 0)
    .map((line) => `- ${line}`)
}

function countExistingContinuations(body: string): number {
  const matches = body.match(/^## Continuation \(Segment \d+/gm)
  return matches ? matches.length : 0
}

/**
 * Pure helper: preserves existing frontmatter via `meeting-document.ts`, updates
 * continuation metadata, and appends a clear continuation divider + optional
 * scratchpad notes + new transcript segment.
 */
export function appendMeetingContinuation(
  existingMarkdown: string,
  segment: ContinuationSegment
): ContinuationResult {
  const cleanTranscript = segment.transcript.trim()
  if (!cleanTranscript) {
    throw new Error('Continuation transcript cannot be empty.')
  }

  const parsed = parseMeetingDocument(existingMarkdown)
  const fields = readMeetingFields(existingMarkdown)
  const eol = parsed?.eol ?? '\n'
  const rawBody = parsed ? parsed.body : existingMarkdown

  const priorFromHeader = Number.parseInt(fields.continued_count ?? '', 10)
  const priorFromBody = countExistingContinuations(rawBody)
  const priorContinuations = Number.isFinite(priorFromHeader)
    ? Math.max(priorFromHeader, priorFromBody)
    : priorFromBody
  const nextContinuationCount = priorContinuations + 1
  const segmentNumber = nextContinuationCount + 1

  const stampIso = segment.continuedAt || new Date().toISOString()
  const dividerStamp = formatDividerTimestamp(stampIso)
  const bullets = normalizeBullets(segment.scratchpadNotes ?? [])

  const parts: string[] = [
    `## Continuation (Segment ${segmentNumber} - ${dividerStamp})`
  ]
  if (bullets.length > 0) {
    parts.push('', '### Scratchpad Notes', ...bullets)
  }
  parts.push('', cleanTranscript)

  const continuationBlock = parts.join(eol)
  const trimmedBody = rawBody.replace(/[\r\n]+$/, '')
  const nextBody = `${trimmedBody}${eol}${eol}${continuationBlock}${eol}`

  let totalDurationMin: number | null = null
  const existingDur = Number.parseFloat(fields.duration_min ?? '')
  if (typeof segment.durationMin === 'number' && Number.isFinite(segment.durationMin) && segment.durationMin >= 0) {
    const base = Number.isFinite(existingDur) && existingDur >= 0 ? existingDur : 0
    totalDurationMin = Math.round((base + segment.durationMin) * 10) / 10
  } else if (Number.isFinite(existingDur) && existingDur >= 0) {
    totalDurationMin = existingDur
  }

  if (!parsed) {
    return {
      document: nextBody,
      segmentNumber,
      totalDurationMin
    }
  }

  let updatedDoc = setMeetingField(parsed, 'continued_count', String(nextContinuationCount))
  updatedDoc = setMeetingField(updatedDoc, 'updated_at', `"${stampIso}"`)
  if (totalDurationMin !== null) {
    updatedDoc = setMeetingField(updatedDoc, 'duration_min', String(totalDurationMin))
  }
  updatedDoc = { ...updatedDoc, body: nextBody }

  return {
    document: serializeMeetingDocument(updatedDoc),
    segmentNumber,
    totalDurationMin
  }
}

/**
 * Pure helper: appends live scratchpad bullets cleanly into an existing meeting
 * document under `## Scratchpad Notes`, preserving frontmatter and transcript.
 */
export function appendScratchpadNotes(
  existingMarkdown: string,
  notes: readonly string[],
  timestampIso?: string
): string {
  const bullets = normalizeBullets(notes)
  if (bullets.length === 0) return existingMarkdown

  const parsed = parseMeetingDocument(existingMarkdown)
  const eol = parsed?.eol ?? '\n'
  const body = parsed ? parsed.body : existingMarkdown
  const sectionHeading = '## Scratchpad Notes'
  const headingIdx = body.indexOf(sectionHeading)

  let nextBody: string
  if (headingIdx >= 0) {
    const afterHeading = headingIdx + sectionHeading.length
    const rest = body.slice(afterHeading)
    const nextHeadingMatch = rest.search(/\r?\n## /)
    const insertPos = nextHeadingMatch >= 0 ? afterHeading + nextHeadingMatch : body.length
    const before = body.slice(0, insertPos).replace(/[\r\n]+$/, '')
    const after = body.slice(insertPos)
    nextBody = `${before}${eol}${bullets.join(eol)}${after.startsWith(eol) ? after : `${eol}${after}`}`
  } else {
    const trimmed = body.replace(/[\r\n]+$/, '')
    nextBody = `${trimmed}${eol}${eol}${sectionHeading}${eol}${bullets.join(eol)}${eol}`
  }

  if (!parsed) return nextBody

  const stamp = timestampIso || new Date().toISOString()
  const updatedDoc = setMeetingField({ ...parsed, body: nextBody }, 'updated_at', `"${stamp}"`)
  return serializeMeetingDocument(updatedDoc)
}

function extractScratchpadBullets(body: string): string[] {
  const bullets: string[] = []
  const lines = body.split(/\r?\n/)
  let inScratchpad = false
  for (const line of lines) {
    if (/^#{2,3}\s+Scratchpad Notes\b/i.test(line)) {
      inScratchpad = true
      continue
    }
    if (inScratchpad && /^#{1,3}\s+/.test(line)) {
      inScratchpad = false
      continue
    }
    if (inScratchpad) {
      const match = line.trim().match(/^[-*]\s+(.+)$/)
      if (match) bullets.push(match[1].trim())
    }
  }
  return bullets
}

/**
 * Pure helper: prepares a fused recap prompt combining original transcript,
 * all continuation segments, and scratchpad bullets (optionally guided by a
 * selected RecapTemplate).
 */
export function buildFusedRecapPromptInput(
  fullMarkdown: string,
  template?: RecapTemplate
): FusedRecapPromptInput {
  const fields = readMeetingFields(fullMarkdown)
  const title = fields.title?.trim() || 'Meeting'
  const body = stripMeetingFrontmatter(fullMarkdown).trim()
  const segmentCount = 1 + countExistingContinuations(body)
  const scratchpadBullets = extractScratchpadBullets(body)

  const promptSections: string[] = [
    `Meeting: ${title}`,
    `Segments: ${segmentCount}`
  ]

  if (template) {
    promptSections.push(
      `Template: ${template.name}`,
      `Required sections: ${template.sections.join(', ')}`
    )
  }

  if (scratchpadBullets.length > 0) {
    promptSections.push(
      '',
      'User Scratchpad Notes (prioritize these points):',
      ...scratchpadBullets.map((b) => `- ${b}`)
    )
  }

  promptSections.push('', 'Combined Meeting Transcript & Notes:', body)

  return {
    title,
    segmentCount,
    scratchpadBullets,
    combinedTranscript: body,
    promptText: promptSections.join('\n')
  }
}

async function atomicWriteText(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(tmpPath, content, 'utf8')
  await rename(tmpPath, filePath)
}

/** Async fs/promises helper: appends a continuation segment directly to a saved meeting file. */
export async function continueMeetingFile(
  filePath: string,
  segment: ContinuationSegment
): Promise<ContinuationResult> {
  const existing = await readFile(filePath, 'utf8')
  const result = appendMeetingContinuation(existing, segment)
  await atomicWriteText(filePath, result.document)
  return result
}

/** Async fs/promises helper: saves live scratchpad bullet notes directly into a meeting file. */
export async function saveScratchpadToMeetingFile(
  filePath: string,
  notes: readonly string[],
  timestampIso?: string
): Promise<string> {
  const existing = await readFile(filePath, 'utf8')
  const updated = appendScratchpadNotes(existing, notes, timestampIso)
  await atomicWriteText(filePath, updated)
  return updated
}
