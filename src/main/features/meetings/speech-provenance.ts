import { createHash } from 'node:crypto'
import { byteLengthRange, countSpeechMarkers, forgetText, hashRemembered, includesRemembered, includesText, joinTextOffLoop, noteTurn, parsePiecesPayload, pieceRopeOrSlice, pieceSpan, sameRemembered, yieldForTurn } from '../../infra/storage/utf8-off-loop'
import type { SpeechDecoded, SpeechProvenanceLimits } from '@shared/meeting-speech-contract'
import { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema, type TranscriptLine } from '@shared/transcript-line'
import { lineOffLoopBatch, preflightLineFlagsOffLoop, safeJsonValuesOffLoop } from '../../infra/process/line-off-loop'
import {
  formatTranscriptWithClocks,
  formatTranscriptWithClocksOffLoop,
  sanitizeSpeakerName
} from './transcript-format'
export type { SpeechDecoded, SpeechProvenanceLimits } from '@shared/meeting-speech-contract'

const PRIVATE_BEGIN = '<!-- metis-speech-provenance:v1 -->'
const PRIVATE_END = '<!-- /metis-speech-provenance -->'
export const SPEECH_TRANSCRIPT_BEGIN = '<!-- metis-speech-transcript:v1 -->'
export const SPEECH_TRANSCRIPT_END = '<!-- /metis-speech-transcript -->'
const FAILURE = 'Speech metadata could not be retained.'
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/
const hash = (text: string): string => createHash('sha256').update(text).digest('hex')
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')
function refuse(): never {
  throw new Error(FAILURE)
}

function trustedLimits(limits: SpeechProvenanceLimits): void {
  const keys = ['maxRecords', 'maxWords', 'maxFieldBytes', 'maxRecordBytes', 'maxPayloadBytes'] as const
  if (!limits || keys.some((key) => !Number.isSafeInteger(limits[key]) || limits[key] <= 0)) refuse()
}
function preflight(value: unknown, limits: SpeechProvenanceLimits, depth = 0, nodes = { count: 0, bytes: 0 }): void {
  const charge = (size: number): void => {
    nodes.bytes += size
    if (nodes.bytes > limits.maxRecordBytes) refuse()
  }
  if (depth > 8 || ++nodes.count > 4096) refuse()
  if (typeof value === 'string') {
    if (bytes(value) > limits.maxFieldBytes) refuse()
    charge(bytes(safeJson(value)))
    return
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) refuse()
    charge(bytes(String(value)))
    return
  }
  if (value === undefined) return
  if (typeof value === 'boolean') {
    charge(value ? 4 : 5)
    return
  }
  if (Array.isArray(value)) {
    if (value.length > 256) refuse()
    charge(2 + Math.max(0, value.length - 1))
    for (const item of value) preflight(item, limits, depth + 1, nodes)
    return
  }
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) refuse()
  const entries = Object.entries(value)
  if (entries.length > 32) refuse()
  charge(2 + Math.max(0, entries.filter(([, item]) => item !== undefined).length - 1))
  for (const [key, item] of entries) {
    if (bytes(key) > 128) refuse()
    if (item !== undefined) charge(bytes(safeJson(key)) + 1)
    preflight(item, limits, depth + 1, nodes)
  }
}

interface CanonState {
  identities: Set<string>
  out: TranscriptLine[]
  words: number
  encodedBytes: number
}

function beginCanonical(input: unknown, limits: SpeechProvenanceLimits): CanonState {
  trustedLimits(limits)
  if (!Array.isArray(input) || input.length === 0 || input.length > limits.maxRecords) refuse()
  return { identities: new Set(), out: [], words: 0, encodedBytes: 0 }
}

function guardCanonicalShape(state: CanonState, raw: unknown, limits: SpeechProvenanceLimits): void {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).some((key) => !TRANSCRIPT_LINE_KEYS.has(key))) refuse()
  const candidate = raw as TranscriptLine
  if (!Number.isFinite(candidate.t) || Math.abs(candidate.t) > 8.64e15 || candidate.provisional === true) refuse()
  if (!candidate.speech) return
  if (candidate.speech.words !== undefined && !Array.isArray(candidate.speech.words)) refuse()
  state.words += candidate.speech.words?.length ?? 0
  if (state.words > limits.maxWords) refuse()
}

function claimCanonicalLine(state: CanonState, line: TranscriptLine): void {
  if (line.name !== undefined) line.name = sanitizeSpeakerName(line.name)
  if (!line.speech) return
  const identity = [line.speech.captureId, line.speech.captureGeneration, line.speech.segment.stream.track, line.speech.segment.stream.epoch, line.speech.segment.index].join(':')
  if (state.identities.has(identity)) refuse()
  state.identities.add(identity)
}

function finishCanonicalLine(state: CanonState, line: TranscriptLine, limits: SpeechProvenanceLimits, size: number): void {
  if (size > limits.maxRecordBytes || (state.encodedBytes += size) > limits.maxPayloadBytes) refuse()
  state.out.push(line)
}

function acceptCanonicalLine(state: CanonState, raw: unknown, limits: SpeechProvenanceLimits): void {
  preflight(raw, limits)
  guardCanonicalShape(state, raw, limits)
  const parsed = TranscriptLineSchema.safeParse(raw)
  if (!parsed.success) refuse()
  claimCanonicalLine(state, parsed.data)
  finishCanonicalLine(state, parsed.data, limits, bytes(safeJson(parsed.data)))
}

function canonicalLines(input: unknown, limits: SpeechProvenanceLimits): TranscriptLine[] {
  const state = beginCanonical(input, limits)
  for (const raw of input as unknown[]) acceptCanonicalLine(state, raw, limits)
  return state.out
}
function yieldNow(): Promise<void> {
  return yieldForTurn()
}
const LOOP_CHUNK = 8_192

function textSliceEnd(text: string, start: number): number {
  let end = Math.min(text.length, start + LOOP_CHUNK)
  if (end < text.length && end > start) {
    const tail = text.charCodeAt(end - 1)
    if (tail >= 0xd800 && tail <= 0xdbff) end--
  }
  if (end <= start) end = Math.min(text.length, start + LOOP_CHUNK)
  return end
}

async function hashOffLoop(text: string): Promise<string> {
  const known = await hashRemembered(text)
  if (known !== undefined) return known
  if (text.length <= LOOP_CHUNK) return hash(text)
  const digest = createHash('sha256')
  for (let index = 0; index < text.length; ) {
    const end = textSliceEnd(text, index)
    digest.update(text.slice(index, end))
    index = end
    await yieldNow()
  }
  return digest.digest('hex')
}

async function sameText(left: string, right: string): Promise<boolean> {
  const known = await sameRemembered(left, right)
  if (known !== undefined) return known
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; ) {
    const end = textSliceEnd(left, index)
    if (left.slice(index, end) !== right.slice(index, end)) return false
    index = end
    await yieldNow()
  }
  return true
}

async function utf8Bytes(text: string): Promise<number> {
  return utf8BytesRange(text, 0, text.length)
}

async function utf8BytesRange(text: string, start: number, end: number): Promise<number> {
  const known = await byteLengthRange(text, start, end)
  if (known !== undefined) return known
  if (end - start <= LOOP_CHUNK) return bytes(text.slice(start, end))
  let size = 0
  for (let index = start; index < end; ) {
    const piece = Math.min(end, textSliceEnd(text, index))
    size += bytes(text.slice(index, piece))
    index = piece
    await yieldNow()
  }
  return size
}

async function stripCarriageReturns(text: string): Promise<string> {
  noteTurn('cr')
  if (includesRemembered(text, '\r') === false) return text
  for (let index = 0; index < text.length; ) {
    const end = textSliceEnd(text, index)
    if (!text.slice(index, end).includes('\r')) {
      index = end
      if (index < text.length) await yieldNow()
      continue
    }
    const parts: string[] = []
    for (let cursor = 0; cursor < text.length; ) {
      let piece = textSliceEnd(text, cursor)
      if (piece < text.length && text[piece - 1] === '\r') piece--
      if (piece <= cursor) piece = textSliceEnd(text, cursor)
      parts.push(text.slice(cursor, piece).replaceAll('\r\n', '\n'))
      cursor = piece
      await yieldNow()
    }
    return joinTextOffLoop(parts)
  }
  return text
}

async function jsonClockArray(clocks: readonly string[]): Promise<string> {
  const parts = ['[']
  for (let index = 0; index < clocks.length; index++) {
    parts.push((index === 0 ? '' : ',') + JSON.stringify(clocks[index]))
    if (index % 64 === 63) await yieldNow()
  }
  parts.push(']')
  return joinTextOffLoop(parts)
}

async function canonicalLinesOffLoop(input: unknown, limits: SpeechProvenanceLimits): Promise<TranscriptLine[]> {
  const state = beginCanonical(input, limits)
  const rows = input as unknown[]
  const pending: TranscriptLine[] = []
  const commit = async (): Promise<void> => {
    const jsons = await safeJsonValuesOffLoop(pending)
    for (let index = 0; index < pending.length; index++) finishCanonicalLine(state, pending[index], limits, bytes(jsons[index]))
    pending.length = 0
  }
  for (let index = 0; index < rows.length; index += lineOffLoopBatch) {
    const slice = rows.slice(index, index + lineOffLoopBatch)
    for (let cursor = 0; cursor < slice.length; cursor++) rows[index + cursor] = undefined
    const kept = await preflightLineFlagsOffLoop(slice, limits)
    for (let cursor = 0; cursor < slice.length; cursor++) {
      if (!kept[cursor]) refuse()
      noteTurn('z' + (index + cursor))
      guardCanonicalShape(state, slice[cursor], limits)
      const parsed = TranscriptLineSchema.safeParse(slice[cursor])
      if (!parsed.success) refuse()
      claimCanonicalLine(state, parsed.data)
      pending.push(parsed.data)
      if (pending.length === lineOffLoopBatch || index + cursor === rows.length - 1) {
        noteTurn('')
        await yieldForTurn(true)
        await commit()
        noteTurn('jy')
      } else await yieldForTurn(process.platform === 'win32')
    }
  }
  return state.out
}
function safeJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

export function escapeSpeechMarkers(text: string): string {
  if (includesRemembered(text, '<!--') === false) return text
  return text.replace(/<!--\s*\/?metis-speech-/g, (marker) => '&lt;' + marker.slice(1))
}

export function refuseReservedSpeechProse(...values: string[]): void {
  if (values.some((value) => /<!--\s*\/?metis-speech-/.test(value)))
    throw new Error('Meeting text contains reserved storage syntax.')
}

function displayClock(t: number): string {
  const date = new Date(t)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

export function encodeSpeechTranscript(
  input: TranscriptLine[],
  limits: SpeechProvenanceLimits,
  savedClocks?: readonly string[]
): string {
  try {
    return encodeTranscript(input, limits, savedClocks)
  } catch {
    return refuse()
  }
}

function encodeTranscript(
  input: TranscriptLine[],
  limits: SpeechProvenanceLimits,
  savedClocks?: readonly string[]
): string {
  const lines = canonicalLines(input, limits)
  if (!lines.some((line) => line.speech)) refuse()
  if (savedClocks && (savedClocks.length !== lines.length || savedClocks.some((clock) => !clockPattern.test(clock))))
    refuse()
  const clocks = savedClocks ?? lines.map((line) => displayClock(line.t))
  const transcript = escapeSpeechMarkers(formatTranscriptWithClocks(lines, clocks)).replaceAll('\r\n', '\n')
  const serialized = lines.map((line) => safeJson(line))
  const prefix = `{"version":1,"clocks":${safeJson(clocks)},"lines":[`
  const suffix = `],"transcriptSha256":"${hash(transcript)}"}`
  const total =
    bytes(prefix) + bytes(suffix) + serialized.reduce((n, item) => n + bytes(item), 0) + serialized.length - 1
  if (total > limits.maxPayloadBytes) refuse()
  const payload = prefix + serialized.join(',') + suffix
  return `${SPEECH_TRANSCRIPT_BEGIN}\n${transcript}\n${SPEECH_TRANSCRIPT_END}\n\n${PRIVATE_BEGIN}\n${payload}\n${PRIVATE_END}`
}

export async function encodeSpeechTranscriptOffLoop(
  input: TranscriptLine[],
  limits: SpeechProvenanceLimits,
  savedClocks?: readonly string[]
): Promise<string> {
  noteTurn('encode')
  try {
    const lines = await canonicalLinesOffLoop(input, limits)
    if (!lines.some((line) => line.speech)) refuse()
    if (savedClocks && (savedClocks.length !== lines.length || savedClocks.some((clock) => !clockPattern.test(clock))))
      refuse()
    const clocks: string[] = []
    if (savedClocks) clocks.push(...savedClocks)
    else {
      for (let index = 0; index < lines.length; index++) {
        clocks.push(displayClock(lines[index].t))
        if (index % 64 === 63) await yieldNow()
      }
    }
    const formatted = await formatTranscriptWithClocksOffLoop(lines, clocks)
    noteTurn('escape')
    const transcript = await stripCarriageReturns(escapeSpeechMarkers(formatted))
    noteTurn('ser')
    const serialized: string[] = []
    for (let index = 0; index < lines.length; index += lineOffLoopBatch) {
      const jsons = await safeJsonValuesOffLoop(lines.slice(index, index + lineOffLoopBatch))
      for (let offset = 0; offset < jsons.length; offset++)
        serialized.push(index + offset === 0 ? jsons[offset] : ',' + jsons[offset])
    }
    const clocksJson = clocks.length > 64 ? await jsonClockArray(clocks) : safeJson(clocks)
    const head = '{"version":1,"clocks":'
    const mid = ',"lines":['
    noteTurn('hash')
    const suffix = `],"transcriptSha256":"${await hashOffLoop(transcript)}"}`
    let total = bytes(head) + bytes(mid) + bytes(suffix) + (await utf8Bytes(clocksJson))
    for (let index = 0; index < serialized.length; index++) {
      total += bytes(serialized[index])
      if (index % 64 === 63) await yieldNow()
    }
    if (total > limits.maxPayloadBytes) refuse()
    const payload = await joinTextOffLoop([head, clocksJson, mid, ...serialized, suffix])
    const encoded = await joinTextOffLoop([
      SPEECH_TRANSCRIPT_BEGIN,
      '\n',
      transcript,
      '\n',
      SPEECH_TRANSCRIPT_END,
      '\n\n',
      PRIVATE_BEGIN,
      '\n',
      payload,
      '\n',
      PRIVATE_END
    ])
    if (payload.length !== encoded.length) forgetText(payload)
    if (transcript.length !== encoded.length && transcript.length !== payload.length) forgetText(transcript)
    if (formatted.length !== transcript.length && formatted.length !== encoded.length) forgetText(formatted)
    return encoded
  } catch {
    return refuse()
  }
}
export type SpeechProjection = { ok: true; publicMarkdown: string } | { ok: false; reason: 'FRAME_AMBIGUOUS' }
interface Span {
  start: number
  end: number
}
function markers(text: string, pattern: RegExp): Span[] {
  return Array.from(text.matchAll(pattern), (match) => ({ start: match.index!, end: match.index! + match[0].length }))
}
function frame(
  text: string
):
  | { ok: true; normalized: string; begin?: Span; end?: Span; transcriptBegin?: Span; transcriptEnd?: Span }
  | { ok: false; reason: 'FRAME_AMBIGUOUS' } {
  const normalized = text.replaceAll('\r\n', '\n')
  const begin = markers(normalized, /^<!-- metis-speech-provenance:[^\r\n>]* -->$/gm)
  const end = markers(normalized, /^<!-- \/metis-speech-provenance -->$/gm)
  const transcriptBegin = markers(normalized, /^<!-- metis-speech-transcript:v1 -->$/gm)
  const transcriptEnd = markers(normalized, /^<!-- \/metis-speech-transcript -->$/gm)
  const reserved = markers(normalized, /<!--\s*\/?metis-speech-/g)
  if (reserved.length !== begin.length + end.length + transcriptBegin.length + transcriptEnd.length)
    return { ok: false, reason: 'FRAME_AMBIGUOUS' }
  if (
    begin.length > 1 ||
    end.length > 1 ||
    transcriptBegin.length > 1 ||
    transcriptEnd.length > 1 ||
    (end.length && !begin.length) ||
    (begin.length && end.length && begin[0].end >= end[0].start) ||
    transcriptBegin.length !== transcriptEnd.length ||
    (transcriptBegin.length &&
      (transcriptBegin[0].end >= transcriptEnd[0].start || !begin.length || transcriptEnd[0].end > begin[0].start))
  )
    return { ok: false, reason: 'FRAME_AMBIGUOUS' }
  return {
    ok: true,
    normalized,
    begin: begin[0],
    end: end[0],
    transcriptBegin: transcriptBegin[0],
    transcriptEnd: transcriptEnd[0]
  }
}

const PROVENANCE_PREFIX = '<!-- metis-speech-provenance:'
const PROVENANCE_END_LINE = '<!-- /metis-speech-provenance -->'
const TRANSCRIPT_BEGIN_LINE = '<!-- metis-speech-transcript:v1 -->'
const TRANSCRIPT_END_LINE = '<!-- /metis-speech-transcript -->'

function lineIs(text: string, start: number, end: number, exact: string): boolean {
  if (end - start !== exact.length) return false
  const span = pieceSpan(text, start, end)
  return span !== undefined ? span === exact : text.startsWith(exact, start)
}

function lineIsProvenanceBegin(text: string, start: number, end: number): boolean {
  const length = end - start
  if (length > 512 || length < PROVENANCE_PREFIX.length + 4) return false
  const line = pieceSpan(text, start, end)
  if (line !== undefined) return line.startsWith(PROVENANCE_PREFIX) && line.endsWith(' -->') && !/[\r\n>]/.test(line.slice(PROVENANCE_PREFIX.length, -4))
  if (!text.startsWith(PROVENANCE_PREFIX, start) || !text.startsWith(' -->', end - 4)) return false
  const middle = text.slice(start + PROVENANCE_PREFIX.length, end - 4)
  return !/[\r\n>]/.test(middle)
}

async function countReservedMarkers(text: string): Promise<number> {
  const known = await countSpeechMarkers(text)
  if (known !== undefined) return known
  let count = 0
  let index = 0
  let sinceYield = 0
  while (index < text.length) {
    if (text.startsWith('<!--', index)) {
      let cursor = index + 4
      while (cursor < text.length && /\s/.test(text[cursor])) {
        cursor++
        if (++sinceYield >= LOOP_CHUNK) {
          await yieldNow()
          sinceYield = 0
        }
      }
      if (text[cursor] === '/') cursor++
      if (text.startsWith('metis-speech-', cursor)) {
        count++
        index = cursor + 'metis-speech-'.length
        continue
      }
    }
    index++
    if (++sinceYield >= LOOP_CHUNK) {
      await yieldNow()
      sinceYield = 0
    }
  }
  return count
}

async function frameOffLoop(
  text: string
): Promise<
  | { ok: true; normalized: string; begin?: Span; end?: Span; transcriptBegin?: Span; transcriptEnd?: Span }
  | { ok: false; reason: 'FRAME_AMBIGUOUS' }
> {
  const normalized = await stripCarriageReturns(text)
  const begin: Span[] = []
  const end: Span[] = []
  const transcriptBegin: Span[] = []
  const transcriptEnd: Span[] = []
  let offset = 0
  while (offset <= normalized.length) {
    let cursor = offset
    let newline = -1
    while (cursor < normalized.length) {
      const windowEnd = Math.min(normalized.length, cursor + LOOP_CHUNK)
      const at = (pieceSpan(normalized, cursor, windowEnd) ?? normalized.slice(cursor, windowEnd)).indexOf('\n')
      if (at >= 0) {
        newline = cursor + at
        break
      }
      cursor = windowEnd
      await yieldNow()
    }
    const lineEnd = newline < 0 ? normalized.length : newline
    if (lineEnd - offset <= 512) {
      if (lineIsProvenanceBegin(normalized, offset, lineEnd)) begin.push({ start: offset, end: lineEnd })
      else if (lineIs(normalized, offset, lineEnd, PROVENANCE_END_LINE)) end.push({ start: offset, end: lineEnd })
      else if (lineIs(normalized, offset, lineEnd, TRANSCRIPT_BEGIN_LINE))
        transcriptBegin.push({ start: offset, end: lineEnd })
      else if (lineIs(normalized, offset, lineEnd, TRANSCRIPT_END_LINE))
        transcriptEnd.push({ start: offset, end: lineEnd })
    }
    if (newline < 0) break
    offset = newline + 1
    await yieldNow()
  }
  const reserved = await countReservedMarkers(normalized)
  if (reserved !== begin.length + end.length + transcriptBegin.length + transcriptEnd.length)
    return { ok: false, reason: 'FRAME_AMBIGUOUS' }
  if (
    begin.length > 1 ||
    end.length > 1 ||
    transcriptBegin.length > 1 ||
    transcriptEnd.length > 1 ||
    (end.length && !begin.length) ||
    (begin.length && end.length && begin[0].end >= end[0].start) ||
    transcriptBegin.length !== transcriptEnd.length ||
    (transcriptBegin.length &&
      (transcriptBegin[0].end >= transcriptEnd[0].start || !begin.length || transcriptEnd[0].end > begin[0].start))
  )
    return { ok: false, reason: 'FRAME_AMBIGUOUS' }
  return {
    ok: true,
    normalized,
    begin: begin[0],
    end: end[0],
    transcriptBegin: transcriptBegin[0],
    transcriptEnd: transcriptEnd[0]
  }
}

export function projectMeetingSpeech(text: string): SpeechProjection {
  const located = frame(text)
  if (!located.ok) return located
  if (!located.begin) return { ok: true, publicMarkdown: text }
  const privateEnd = located.end ? located.end.end : located.normalized.length
  let publicMarkdown = located.normalized.slice(0, located.begin.start) + located.normalized.slice(privateEnd)
  if (located.transcriptBegin && located.transcriptEnd)
    publicMarkdown = publicMarkdown
      .replace(SPEECH_TRANSCRIPT_BEGIN + '\n', '')
      .replace('\n' + SPEECH_TRANSCRIPT_END, '')
  return { ok: true, publicMarkdown }
}

export async function projectMeetingSpeechOffLoop(text: string): Promise<SpeechProjection> {
  if (text.length <= LOOP_CHUNK) return projectMeetingSpeech(text)
  const located = await frameOffLoop(text)
  if (!located.ok) return located
  if (!located.begin) return { ok: true, publicMarkdown: text }
  const privateEnd = located.end ? located.end.end : located.normalized.length
  const tb = located.transcriptBegin
  const te = located.transcriptEnd
  const ranges: Array<[number, number]> = tb && te
    ? [[0, tb.start], [tb.end + 1, te.start - 1], [te.end, located.begin.start], [privateEnd, located.normalized.length]]
    : [[0, located.begin.start], [privateEnd, located.normalized.length]]
  const chunks: string[] = []
  for (const [from, to] of ranges) chunks.push(await pieceRopeOrSlice(located.normalized, from, to))
  return { ok: true, publicMarkdown: await joinTextOffLoop(chunks) }
}

export function decodeMeetingSpeech(text: string, limits?: SpeechProvenanceLimits): SpeechDecoded {
  const projected = projectMeetingSpeech(text)
  if (!projected.ok) return projected
  const located = frame(text)
  if (!located.ok) return located
  if (!located.begin) return { ...projected, status: 'absent' }
  const unavailable = { ...projected, status: 'unavailable' as const }
  if (!limits || !located.end || !located.transcriptBegin || !located.transcriptEnd) return unavailable
  try {
    trustedLimits(limits)
    if (located.normalized.slice(located.begin.start, located.begin.end) !== PRIVATE_BEGIN) return unavailable
    const payloadText = located.normalized.slice(located.begin.end, located.end.start).trim()
    if (bytes(payloadText) > limits.maxPayloadBytes) return unavailable
    const payload = JSON.parse(payloadText) as Record<string, unknown>
    if (
      !payload ||
      typeof payload !== 'object' ||
      Object.keys(payload).sort().join(',') !== 'clocks,lines,transcriptSha256,version' ||
      payload.version !== 1 ||
      !Array.isArray(payload.clocks) ||
      !Array.isArray(payload.lines) ||
      payload.clocks.length !== payload.lines.length ||
      payload.clocks.some((clock) => typeof clock !== 'string' || !clockPattern.test(clock)) ||
      typeof payload.transcriptSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(payload.transcriptSha256)
    )
      return unavailable
    const lines = canonicalLines(payload.lines, limits)
    if (!lines.some((line) => line.speech)) return unavailable
    const transcript = located.normalized.slice(located.transcriptBegin.end + 1, located.transcriptEnd.start - 1)
    const canonical = escapeSpeechMarkers(formatTranscriptWithClocks(lines, payload.clocks as string[])).replaceAll(
      '\r\n',
      '\n'
    )
    if (canonical !== transcript || hash(transcript) !== payload.transcriptSha256) return unavailable
    return { ...projected, status: 'valid', lines, clocks: payload.clocks as string[] }
  } catch {
    return unavailable
  }
}

function skipWs(text: string, index: number): number {
  while (index < text.length && (pieceSpan(text, index, index + 1)?.charCodeAt(0) ?? text.charCodeAt(index)) <= 32) index++
  return index
}

function scanJsonValue(text: string, start: number): number {
  let index = skipWs(text, start)
  const head = text[index]
  if (head === '"') {
    index++
    while (index < text.length) {
      if (text[index] === '\\') {
        index += 2
        continue
      }
      if (text[index] === '"') return index + 1
      index++
    }
    throw new Error('string')
  }
  if (head === '{' || head === '[') {
    const open = head
    const close = head === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    for (; index < text.length; index++) {
      const char = text[index]
      if (inString) {
        if (char === '\\') {
          index++
          continue
        }
        if (char === '"') inString = false
        continue
      }
      if (char === '"') {
        inString = true
        continue
      }
      if (char === open) depth++
      else if (char === close) {
        depth--
        if (depth === 0) return index + 1
      }
    }
    throw new Error('nest')
  }
  const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|^true|^false|^null/.exec(text.slice(index))
  if (!match) throw new Error('literal')
  return index + match[0].length
}
async function parseJsonArrayOffLoop(text: string, start: number): Promise<{ value: unknown[]; end: number }> {
  let index = skipWs(text, start)
  if (text[index] !== '[') throw new Error('array')
  index++
  const value: unknown[] = []
  index = skipWs(text, index)
  if (text[index] === ']') return { value, end: index + 1 }
  for (;;) {
    const end = scanJsonValue(text, index)
    value.push(JSON.parse(text.slice(skipWs(text, index), end)))
    index = skipWs(text, end)
    if (value.length % 8 === 0) await yieldNow()
    if (text[index] === ',') {
      index = skipWs(text, index + 1)
      continue
    }
    if (text[index] === ']') return { value, end: index + 1 }
    throw new Error('array')
  }
}
async function parseSpeechPayloadOffLoop(payloadText: string, start = 0): Promise<Record<string, unknown>> {
  let index = skipWs(payloadText, start)
  if (payloadText[index] !== '{') throw new Error('object')
  index++
  const result: Record<string, unknown> = {}
  index = skipWs(payloadText, index)
  if (payloadText[index] === '}') return result
  for (;;) {
    const keyEnd = scanJsonValue(payloadText, index)
    const key = JSON.parse(payloadText.slice(skipWs(payloadText, index), keyEnd)) as string
    index = skipWs(payloadText, keyEnd)
    if (payloadText[index] !== ':') throw new Error('colon')
    index = skipWs(payloadText, index + 1)
    if (key === 'lines' && payloadText[index] === '[') {
      const parsed = await parseJsonArrayOffLoop(payloadText, index)
      result.lines = parsed.value
      index = parsed.end
    } else {
      const valueEnd = scanJsonValue(payloadText, index)
      result[key] = JSON.parse(payloadText.slice(skipWs(payloadText, index), valueEnd))
      index = valueEnd
    }
    index = skipWs(payloadText, index)
    if (payloadText[index] === ',') {
      index = skipWs(payloadText, index + 1)
      continue
    }
    if (payloadText[index] === '}') return result
    throw new Error('object')
  }
}
async function clocksAreDisplayTimes(clocks: unknown[]): Promise<boolean> {
  for (let index = 0; index < clocks.length; index++) {
    const clock = clocks[index]
    if (typeof clock !== 'string' || !clockPattern.test(clock)) return false
    if (index % 128 === 127) await yieldNow()
  }
  return true
}
export async function decodeMeetingSpeechOffLoop(
  text: string,
  limits?: SpeechProvenanceLimits
): Promise<SpeechDecoded> {
  if (!includesText(text, 'metis-speech-')) return decodeMeetingSpeech(text, limits)
  const projected = await projectMeetingSpeechOffLoop(text)
  if (!projected.ok) return projected
  const located = await frameOffLoop(text)
  if (!located.ok) return located
  if (!located.begin) return { ...projected, status: 'absent' }
  const unavailable = { ...projected, status: 'unavailable' as const }
  if (!limits || !located.end || !located.transcriptBegin || !located.transcriptEnd) return unavailable
  try {
    trustedLimits(limits)
    if ((pieceSpan(located.normalized, located.begin.start, located.begin.end) ?? located.normalized.slice(located.begin.start, located.begin.end)) !== PRIVATE_BEGIN) return unavailable
    const payloadStart = skipWs(located.normalized, located.begin.end)
    let payloadEnd = located.end.start
    while (payloadEnd > payloadStart && (pieceSpan(located.normalized, payloadEnd - 1, payloadEnd)?.charCodeAt(0) ?? located.normalized.charCodeAt(payloadEnd - 1)) <= 32) payloadEnd--
    if ((await utf8BytesRange(located.normalized, payloadStart, payloadEnd)) > limits.maxPayloadBytes) return unavailable
    await yieldNow()
    noteTurn('parse')
    const payload = (await parsePiecesPayload(located.normalized, payloadStart, payloadEnd)) ?? (await parseSpeechPayloadOffLoop(located.normalized, payloadStart))
    noteTurn('')
    if (
      Object.keys(payload).sort().join(',') !== 'clocks,lines,transcriptSha256,version' ||
      payload.version !== 1 ||
      !Array.isArray(payload.clocks) ||
      !Array.isArray(payload.lines) ||
      payload.clocks.length !== payload.lines.length ||
      !(await clocksAreDisplayTimes(payload.clocks)) ||
      typeof payload.transcriptSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(payload.transcriptSha256)
    )
      return unavailable
    const lines = await canonicalLinesOffLoop(payload.lines, limits)
    if (!lines.some((line) => line.speech)) return unavailable
    const transcript = await pieceRopeOrSlice(located.normalized, located.transcriptBegin.end + 1, located.transcriptEnd.start - 1)
    const canonical = await stripCarriageReturns(
      escapeSpeechMarkers(await formatTranscriptWithClocksOffLoop(lines, payload.clocks as string[]))
    )
    if (!(await sameText(canonical, transcript)) || (await hashOffLoop(transcript)) !== payload.transcriptSha256)
      return unavailable
    return { ...projected, status: 'valid', lines, clocks: payload.clocks as string[] }
  } catch {
    return unavailable
  }
}
export function rewriteSpeechTranscript(
  text: string,
  lines: TranscriptLine[],
  limits?: SpeechProvenanceLimits
): string | null {
  const located = frame(text)
  if (!located.ok) refuse()
  if (!located.begin) return null
  const decoded = decodeMeetingSpeech(text, limits)
  if (!decoded.ok || decoded.status !== 'valid' || !limits || !located.transcriptBegin || !located.end) refuse()
  const savedClocks = new Map(decoded.lines.map((line, index) => [line.t, decoded.clocks[index]]))
  // Preserve clock evidence for unchanged timestamps. Deliberately new timestamps use current local time.
  const clocks = lines.map((line) => savedClocks.get(line.t) ?? displayClock(line.t))
  const rendered = lines.some((line) => line.speech)
    ? encodeSpeechTranscript(lines, limits, clocks)
    : formatTranscriptWithClocks(lines, clocks)
  return (
    located.normalized.slice(0, located.transcriptBegin.start) + rendered + located.normalized.slice(located.end.end)
  )
}
export function meetingSpeechTailOffset(text: string): number {
  const located = frame(text)
  if (!located.ok || (located.begin && !located.end)) refuse()
  // Callers use the original string; CRLF normalization changes offsets, so search the validated end.
  return located.end ? text.indexOf(PRIVATE_END) + PRIVATE_END.length : 0
}
function speechPrefix(located: {
  ok: true
  normalized: string
  begin?: Span
  end?: Span
  transcriptBegin?: Span
}): string | null {
  if (!located.begin) return null
  if (!located.transcriptBegin || !located.end) refuse()
  const before = pieceSpan(located.normalized, 0, located.transcriptBegin.start) ?? located.normalized.slice(0, located.transcriptBegin.start)
  const sibling = /(?:^|\n)## Full transcript\n+$/.exec(before)
  if (!sibling) refuse()
  return before.slice(0, sibling.index + (before[sibling.index] === '\n' ? 1 : 0))
}
export function meetingSpeechPrefix(text: string): string | null {
  const located = frame(text)
  if (!located.ok) refuse()
  return speechPrefix(located)
}
export async function meetingSpeechPrefixOffLoop(text: string): Promise<string | null> {
  const located = text.length > LOOP_CHUNK ? await frameOffLoop(text) : frame(text)
  if (!located.ok) refuse()
  return speechPrefix(located)
}
export function rewriteMeetingSpeechRecap(text: string, recap: string): string | null {
  const prefix = meetingSpeechPrefix(text)
  if (prefix === null) return null
  const normalized = text.replaceAll('\r\n', '\n')
  const tail = normalized.slice(prefix.length)
  const notes = /^## Notes & follow-ups[\n]+/m.exec(prefix)
  const head = notes ? prefix.slice(0, notes.index + notes[0].length) : prefix + '## Notes & follow-ups\n\n'
  return head + escapeSpeechMarkers(recap).trim() + '\n\n' + tail
}
