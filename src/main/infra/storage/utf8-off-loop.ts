import { createCipheriv, createHash } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setImmediate } from 'node:timers'

/** Bytes decoded or encoded before the event loop gets another turn. */
const CHUNK = 8_192

function yieldNow(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

export async function traceLoop<T>(label: string, body: () => Promise<T>): Promise<T> {
  if (process.env.METIS_LOOP_DEBUG !== '1') return body()
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  try {
    return await body()
  } finally {
    delay.disable()
    console.log('loop', label, (delay.max / 1e6).toFixed(1))
  }
}

interface Remembered {
  pieces: readonly string[]
  offsets: number[]
  /** Indexes of pieces that can contain a speech marker. Absent when that scan was not done. */
  marked?: readonly number[]
}

// Strings cannot be WeakMap keys, and Map hashes a rope, which flattens every byte in one turn.
// Reference equality does not. Only ropes above one chunk are stored, so short slices cannot evict them.
// globalThis: vitest loads this module twice, and a per-instance list made every lookup miss.
interface PieceEntry {
  text: string
  rem: Remembered
}
const piecesOf = ((globalThis as { __metisFlatPieces?: PieceEntry[] }).__metisFlatPieces ??= [])
const MAX_REMEMBERED = 48

function pieceTotal(rem: Remembered): number {
  const last = rem.pieces.length - 1
  return rem.offsets[last] + rem.pieces[last].length
}

let lastText: string | undefined
let lastRem: Remembered | undefined

function dropEntry(text: string): void {
  const index = piecesOf.findIndex((entry) => entry.text === text)
  if (index >= 0) piecesOf.splice(index, 1)
  if (lastText === text) {
    lastText = undefined
    lastRem = undefined
  }
}

function retain(text: string, rem: Remembered): void {
  // Do not compare `text` with the other ropes. Same-length `===` flattens both.
  const entry: PieceEntry = { text, rem }
  piecesOf.push(entry)
  lastText = text
  lastRem = rem
  while (piecesOf.length > MAX_REMEMBERED) {
    const small = piecesOf.findIndex((item) => item !== entry && item.text.length <= 1_000_000)
    const victim = small >= 0 ? small : piecesOf.findIndex((item) => item !== entry)
    if (victim < 0) break
    piecesOf.splice(victim, 1)
  }
}

function recall(text: string): Remembered | undefined {
  if (text === lastText) return lastRem
  const started = performance.now()
  let rem: Remembered | undefined
  let sameLength = 0
  for (let index = piecesOf.length - 1; index >= 0; index--) {
    const candidate = piecesOf[index].text
    if (candidate.length !== text.length) continue
    sameLength++
    if (candidate === text) {
      rem = piecesOf[index].rem
      break
    }
  }
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - started > 5)
    console.log('recall-scan', (performance.now() - started).toFixed(1), sameLength, piecesOf.length, text.length)
  if (!rem || pieceTotal(rem) !== text.length) {
    if (rem) dropEntry(text)
    lastText = text
    lastRem = undefined
    return undefined
  }
  lastText = text
  lastRem = rem
  return rem
}

/** Flat pieces that concatenate to `text`. Reading the rope itself flattens every byte in one turn. */
export function flatPieces(text: string): readonly string[] | undefined {
  return recall(text)?.pieces
}

/** Drop a rope the caller is about to release, so a later collection does not keep tracing it. */
export function forgetText(text: string): void {
  dropEntry(text)
}

/** Drop every pinned rope. Callers that still hold a string must not read it with the piece helpers. */
export function forgetAllText(): void {
  piecesOf.length = 0
  lastText = undefined
  lastRem = undefined
}

export function hasPieces(text: string): boolean {
  return flatPieces(text) !== undefined
}

/** Remember pieces that concatenate to `text`. Nested remembered ropes are expanded. */
export function rememberPieces(text: string, parts: readonly string[]): void {
  const flat: string[] = []
  for (const part of parts) {
    if (part.length === 0) continue
    const nested = flatPieces(part)
    if (nested) {
      for (const piece of nested) if (piece.length > 0) flat.push(piece)
    } else flat.push(part)
  }
  if (flat.length <= 1 || text.length <= CHUNK) {
    if (text.length > 1_000_000 && process.env.METIS_LOOP_DEBUG === '1') console.log('pieces-short', flat.length, text.length)
    return
  }
  let size = 0
  const offsets = new Array<number>(flat.length)
  for (let index = 0; index < flat.length; index++) {
    offsets[index] = size
    size += flat[index].length
  }
  if (size !== text.length) {
    if (process.env.METIS_LOOP_DEBUG === '1') console.log('pieces-bail', flat.length, size, text.length)
    return
  }
  retain(text, { pieces: flat, offsets })
}

function locate(rem: Remembered, index: number): number {
  let lo = 0
  let hi = rem.pieces.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (rem.offsets[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return lo
}

function subpieces(text: string, start: number, end: number): string[] | undefined {
  const rem = recall(text)
  if (!rem) return undefined
  if (end <= start) return []
  const out: string[] = []
  // Start at the piece that contains `start`. Walking from piece 0 on every line copies the whole meeting.
  let index = start <= 0 ? 0 : locate(rem, Math.min(start, rem.offsets[rem.offsets.length - 1]))
  for (; index < rem.pieces.length; index++) {
    const offset = rem.offsets[index]
    if (offset >= end) break
    const piece = rem.pieces[index]
    const next = offset + piece.length
    if (next > start) {
      const from = Math.max(0, start - offset)
      const to = Math.min(piece.length, end - offset)
      out.push(from === 0 && to === piece.length ? piece : piece.slice(from, to))
    }
  }
  return out
}

/** Copy of [start, end) taken from flat pieces. Undefined when `text` is not a remembered rope. */
export function pieceSpan(text: string, start: number, end = text.length): string | undefined {
  const parts = subpieces(text, start, end)
  if (!parts) return undefined
  let out = ''
  for (const part of parts) out += part
  return out
}

export function pieceRopeSync(text: string, start: number, end = text.length): string | undefined {
  const parts = subpieces(text, start, end)
  if (!parts) return undefined
  let out = ''
  for (const part of parts) out += part
  rememberPieces(out, parts)
  return out
}

export async function pieceRope(text: string, start: number, end = text.length): Promise<string | undefined> {
  const started = performance.now()
  const parts = subpieces(text, start, end)
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - started > 5)
    console.log('subpieces', (performance.now() - started).toFixed(1), end - start, parts?.length ?? -1)
  if (!parts) return undefined
  return joinTextOffLoop(parts)
}

/** Remembered range, or an 8KB slice walk when the rope was evicted. One slice of a long rope flattens it. */
export async function pieceRopeOrSlice(text: string, start: number, end = text.length): Promise<string> {
  const rope = await pieceRope(text, start, end)
  if (rope !== undefined) return rope
  const started = performance.now()
  const parts: string[] = []
  let slowest = 0
  for (let index = start; index < end; ) {
    let pieceEnd = Math.min(end, index + CHUNK)
    if (pieceEnd < end && pieceEnd > index) {
      const tail = text.charCodeAt(pieceEnd - 1)
      if (tail >= 0xd800 && tail <= 0xdbff) pieceEnd--
    }
    if (pieceEnd <= index) pieceEnd = Math.min(end, index + CHUNK)
    const cut = performance.now()
    parts.push(text.slice(index, pieceEnd))
    slowest = Math.max(slowest, performance.now() - cut)
    index = pieceEnd
    if (parts.length % 4 === 0) await yieldNow()
  }
  if (process.env.METIS_LOOP_DEBUG === '1')
    console.log('rope-miss', (performance.now() - started).toFixed(1), slowest.toFixed(1), end - start, parts.length)
  return joinTextOffLoop(parts)
}

export async function joinTextOffLoop(parts: string[]): Promise<string> {
  // Append each flat piece and yield often. One turn must not walk thousands of records.
  let out = ''
  const flat: string[] = []
  let slowest = 0
  for (const part of parts) {
    if (part.length === 0) continue
    const recalled = performance.now()
    const nested = flatPieces(part)
    slowest = Math.max(slowest, performance.now() - recalled)
    const pieces = nested ?? [part]
    for (const piece of pieces) {
      if (piece.length === 0) continue
      const appended = performance.now()
      flat.push(piece)
      out += piece
      slowest = Math.max(slowest, performance.now() - appended)
      if (flat.length % 8 === 0) await yieldNow()
    }
    // The parent now holds these pieces. Keeping the child rope too pins a second copy until GC pauses.
    if (nested) {
      dropEntry(part)
      if (lastText === part) {
        lastText = undefined
        lastRem = undefined
      }
    }
  }
  await storePieces(out, flat)
  if (process.env.METIS_LOOP_DEBUG === '1' && slowest > 5)
    console.log('join-max', slowest.toFixed(1), out.length, flat.length, parts.length)
  return out
}

async function storePieces(text: string, flat: string[]): Promise<void> {
  if (flat.length <= 1 || text.length <= CHUNK) return
  const offsets = new Array<number>(flat.length)
  const marked = new Set<number>()
  let size = 0
  let widest = 0
  let slowest = 0
  for (let index = 0; index < flat.length; index++) {
    const started = performance.now()
    const piece = flat[index]
    if (piece.length > widest) widest = piece.length
    offsets[index] = size
    size += piece.length
    if (piece.includes('\r') || piece.includes('<!--') || piece.includes('metis-speech-')) marked.add(index)
    if (index > 0 && markerBoundary(flat[index - 1], piece)) {
      marked.add(index - 1)
      marked.add(index)
    }
    slowest = Math.max(slowest, performance.now() - started)
    if (index % 32 === 31) await yieldNow()
  }
  if (process.env.METIS_LOOP_DEBUG === '1' && slowest > 5) console.log('store-max', slowest.toFixed(1), flat.length, widest)
  if (size !== text.length) {
    if (process.env.METIS_LOOP_DEBUG === '1') console.log('pieces-bail', flat.length, size, text.length)
    return
  }
  if (process.env.METIS_LOOP_DEBUG === '1' && text.length > 1_000_000)
    console.log('pieces-ok', flat.length, text.length, widest)
  const setStarted = performance.now()
  retain(text, {
    pieces: flat,
    offsets,
    marked: marked.size > 128 ? undefined : [...marked].sort((a, b) => a - b),
  })
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - setStarted > 5)
    console.log('retain', (performance.now() - setStarted).toFixed(1), text.length, flat.length)
}

function hinted(needle: string): boolean {
  return needle.includes('<!--') || needle.includes('metis-speech-') || needle.includes('\r')
}

/** Chars of `needle` that sit on `left` when the match crosses into `right`. Zero when it does not. */
function spanWidth(left: string, right: string, needle: string): number {
  const max = Math.min(needle.length - 1, left.length)
  for (let width = 1; width <= max; width++) {
    if (needle.length - width <= right.length && left.endsWith(needle.slice(0, width)) && right.startsWith(needle.slice(width)))
      return width
  }
  return 0
}

function markerBoundary(left: string, right: string): boolean {
  const edge = left.slice(-20) + right.slice(0, 20)
  if (!edge.includes('<') && !edge.includes('metis') && !edge.includes('\r')) return false
  return spanWidth(left, right, '<!--') > 0 || spanWidth(left, right, 'metis-speech-') > 0
}

function scanPieces(rem: Remembered, needle: string, from: number): number {
  const overlap = Math.max(0, needle.length - 1)
  let carry = ''
  let carryAt = 0
  for (let index = 0; index < rem.pieces.length; index++) {
    const piece = rem.pieces[index]
    const origin = rem.offsets[index]
    if (origin + piece.length > from) {
      const local = piece.indexOf(needle, Math.max(0, from - origin))
      if (local >= 0) return origin + local
    }
    if (carry.length > 0) {
      const at = (carry + piece.slice(0, overlap)).indexOf(needle)
      if (at >= 0 && carryAt + at >= from) return carryAt + at
    }
    carry = overlap === 0 ? '' : piece.slice(-overlap)
    carryAt = origin + piece.length - carry.length
  }
  return -1
}

function findMarked(rem: Remembered, needle: string, from: number): number {
  let best = -1
  const take = (at: number): void => {
    if (at >= from && (best < 0 || at < best)) best = at
  }
  for (const index of rem.marked ?? []) {
    const piece = rem.pieces[index]
    const origin = rem.offsets[index]
    const local = piece.indexOf(needle, Math.max(0, from - origin))
    if (local >= 0) take(origin + local)
    const next = rem.pieces[index + 1]
    if (next) {
      const width = spanWidth(piece, next, needle)
      if (width > 0) take(origin + piece.length - width)
    }
    if (index > 0) {
      const prev = rem.pieces[index - 1]
      const width = spanWidth(prev, piece, needle)
      if (width > 0) take(rem.offsets[index - 1] + prev.length - width)
    }
  }
  return best
}

export function includesRemembered(text: string, needle: string): boolean | undefined {
  const rem = recall(text)
  if (!rem) return undefined
  if (needle.length === 0) return true
  const at = rem.marked && hinted(needle) ? findMarked(rem, needle, 0) : scanPieces(rem, needle, 0)
  return at >= 0
}

export function includesText(text: string, needle: string): boolean {
  const started = performance.now()
  const known = includesRemembered(text, needle)
  if (known !== undefined) {
    if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - started > 5)
      console.log('includes-known', (performance.now() - started).toFixed(1), text.length)
    return known
  }
  const found = text.includes(needle)
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - started > 5)
    console.log('includes-flat', (performance.now() - started).toFixed(1), text.length)
  return found
}

export function findInPieces(text: string, needle: string, from = 0): number | undefined {
  const rem = recall(text)
  if (!rem) return undefined
  if (needle.length === 0) return from
  return rem.marked && hinted(needle) ? findMarked(rem, needle, from) : scanPieces(rem, needle, from)
}

export async function byteLengthRemembered(text: string): Promise<number | undefined> {
  return byteLengthRange(text, 0, text.length)
}

export async function byteLengthRange(text: string, start: number, end: number): Promise<number | undefined> {
  const rem = recall(text)
  if (!rem) return undefined
  const pieces = rem.pieces
  let size = 0
  for (let index = 0; index < pieces.length; index++) {
    const origin = rem.offsets[index]
    const piece = pieces[index]
    const next = origin + piece.length
    if (next > start && origin < end) {
      const from = Math.max(0, start - origin)
      const to = Math.min(piece.length, end - origin)
      size += Buffer.byteLength(from === 0 && to === piece.length ? piece : piece.slice(from, to), 'utf8')
    }
    if (origin >= end) break
    if (index % 32 === 31) await yieldNow()
  }
  return size
}

export async function hashRemembered(text: string): Promise<string | undefined> {
  const pieces = flatPieces(text)
  if (!pieces) return undefined
  const digest = createHash('sha256')
  for (let index = 0; index < pieces.length; index++) {
    digest.update(pieces[index])
    if (index % 32 === 31) await yieldNow()
  }
  return digest.digest('hex')
}

export async function sameRemembered(left: string, right: string): Promise<boolean | undefined> {
  const a = flatPieces(left)
  const b = flatPieces(right)
  if (!a || !b) return undefined
  if (left.length !== right.length) return false
  let ia = 0
  let ib = 0
  let oa = 0
  let ob = 0
  let steps = 0
  while (ia < a.length && ib < b.length) {
    const n = Math.min(a[ia].length - oa, b[ib].length - ob)
    if (a[ia].slice(oa, oa + n) !== b[ib].slice(ob, ob + n)) return false
    oa += n
    ob += n
    if (oa === a[ia].length) {
      ia++
      oa = 0
    }
    if (ob === b[ib].length) {
      ib++
      ob = 0
    }
    if (++steps % 32 === 0) await yieldNow()
  }
  return ia === a.length && ib === b.length
}

const MARKER_TAIL = 64

/** Same count as a full-text scan for speech-marker comments, without flattening a remembered rope. */
export async function countSpeechMarkers(text: string): Promise<number | undefined> {
  const pieces = flatPieces(text)
  if (!pieces) return undefined
  const needle = /<!--\s*\/?metis-speech-/g
  let count = 0
  let prev = ''
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]
    const chunk = prev + piece
    needle.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = needle.exec(chunk))) {
      if (match.index + match[0].length > prev.length) count++
      if (needle.lastIndex === match.index) needle.lastIndex++
    }
    prev = chunk.slice(-MARKER_TAIL)
    if (index % 24 === 23) await yieldNow()
  }
  return count
}

const TRANSCRIPT_BEGIN = '<!-- metis-speech-transcript:v1 -->'
const TRANSCRIPT_END = '<!-- /metis-speech-transcript -->'

/** Drops the owned transcript markers when each marker and its adjacent newline is its own piece. */
export function stripSpeechTranscriptMarkers(text: string): string | undefined {
  const pieces = flatPieces(text)
  if (!pieces) return undefined
  const kept: string[] = []
  let removed = 0
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]
    if (piece === TRANSCRIPT_BEGIN && pieces[index + 1] === '\n') {
      removed++
      index++
      continue
    }
    if (piece === '\n' && pieces[index + 1] === TRANSCRIPT_END) {
      removed++
      index++
      continue
    }
    kept.push(piece)
  }
  if (removed !== 2) return undefined
  let out = ''
  for (const piece of kept) out += piece
  rememberPieces(out, kept)
  return out
}

/** Char access over remembered pieces. Reads the flat piece directly, so a scan never copies the meeting. */
class PieceWindow {
  private piece = 0
  private anchor = 0
  constructor(
    private rem: Remembered,
    readonly length: number
  ) {}
  private seek(index: number): void {
    if (index < this.anchor) {
      this.piece = locate(this.rem, Math.max(0, index))
      this.anchor = this.rem.offsets[this.piece] ?? 0
    }
    while (
      this.piece < this.rem.pieces.length - 1 &&
      this.anchor + this.rem.pieces[this.piece].length <= index
    ) {
      this.anchor += this.rem.pieces[this.piece].length
      this.piece++
    }
  }
  at(index: number): string {
    this.seek(index)
    const text = this.rem.pieces[this.piece]
    const local = index - this.anchor
    return text && local >= 0 && local < text.length ? text[local] : ''
  }
  code(index: number): number {
    this.seek(index)
    const text = this.rem.pieces[this.piece]
    const local = index - this.anchor
    return text && local >= 0 && local < text.length ? text.charCodeAt(local) : 0
  }
}

function scanPieceValue(chars: PieceWindow, text: string, start: number): number {
  let index = start
  while (index < chars.length && chars.code(index) <= 32) index++
  const head = chars.at(index)
  if (head === '"') {
    index++
    while (index < chars.length) {
      if (chars.at(index) === '\\') {
        index += 2
        continue
      }
      if (chars.at(index) === '"') return index + 1
      index++
    }
    throw new Error('string')
  }
  if (head === '{' || head === '[') {
    const open = head
    const close = head === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    for (; index < chars.length; index++) {
      const char = chars.at(index)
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
  const literal = pieceSpan(text, index, Math.min(chars.length, index + 32)) ?? ''
  const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|^true|^false|^null/.exec(literal)
  if (!match) throw new Error('literal')
  return index + match[0].length
}

/**
 * Same object as parsing the payload string. Character reads stay on the flat pieces, so the
 * joined meeting is never flattened. Undefined when `text` has no remembered pieces.
 */
export async function parsePiecesPayload(
  text: string,
  start: number,
  end: number
): Promise<Record<string, unknown> | undefined> {
  return traceLoop('parse', () => parsePiecesNow(text, start, end))
}

async function parsePiecesNow(
  text: string,
  start: number,
  end: number
): Promise<Record<string, unknown> | undefined> {
  const rem = recall(text)
  if (!rem || end < start) return undefined
  const chars = new PieceWindow(rem, text.length)
  const skip = (index: number): number => {
    while (index < text.length && chars.code(index) <= 32) index++
    return index
  }
  try {
    let index = skip(start)
    if (chars.at(index) !== '{') return undefined
    index++
    const result: Record<string, unknown> = {}
    index = skip(index)
    if (chars.at(index) === '}') return result
    for (;;) {
      const keyEnd = scanPieceValue(chars, text, index)
      const key = JSON.parse(pieceSpan(text, skip(index), keyEnd) ?? '') as string
      index = skip(keyEnd)
      if (chars.at(index) !== ':') return undefined
      index = skip(index + 1)
      if ((key === 'lines' || key === 'clocks') && chars.at(index) === '[') {
        index = skip(index + 1)
        const lines: unknown[] = []
        if (chars.at(index) !== ']') {
          for (;;) {
            const valueEnd = scanPieceValue(chars, text, index)
            lines.push(JSON.parse(pieceSpan(text, skip(index), valueEnd) ?? ''))
            index = skip(valueEnd)
            await yieldNow()
            if (chars.at(index) === ',') {
              index = skip(index + 1)
              continue
            }
            if (chars.at(index) === ']') break
            return undefined
          }
        }
        result[key] = lines
        index = index + 1
      } else {
        const valueEnd = scanPieceValue(chars, text, index)
        result[key] = JSON.parse(pieceSpan(text, skip(index), valueEnd) ?? '')
        index = valueEnd
      }
      index = skip(index)
      if (chars.at(index) === ',') {
        index = skip(index + 1)
        continue
      }
      if (chars.at(index) === '}') return result
      return undefined
    }
  } catch (error) {
    if (process.env.METIS_LOOP_DEBUG === '1') console.log('parse-throw', error instanceof Error ? error.message : String(error))
    return undefined
  }
}

function textEnd(text: string, start: number): number {
  let end = Math.min(text.length, start + CHUNK)
  if (end < text.length && end > start) {
    const tail = text.charCodeAt(end - 1)
    if (tail >= 0xd800 && tail <= 0xdbff) end--
  }
  if (end <= start) end = Math.min(text.length, start + CHUNK)
  return end
}

function byteEnd(bytes: Uint8Array, start: number): number {
  let end = Math.min(bytes.length, start + CHUNK)
  while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) end--
  if (end <= start) end = Math.min(bytes.length, start + CHUNK)
  return end
}

async function bufferFromPieces(pieces: readonly string[]): Promise<Buffer> {
  // One buffer, filled from flat pieces. A temporary Buffer per piece was a major collection.
  let size = 0
  for (let index = 0; index < pieces.length; index++) {
    size += Buffer.byteLength(pieces[index])
    if (index % 32 === 31) await yieldNow()
  }
  const data = Buffer.allocUnsafe(size)
  let offset = 0
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]
    if (piece.length > CHUNK) {
      for (let cursor = 0; cursor < piece.length; ) {
        const end = textEnd(piece, cursor)
        offset += data.write(piece.slice(cursor, end), offset, 'utf8')
        cursor = end
        await yieldNow()
      }
    } else if (piece.length > 0) offset += data.write(piece, offset, 'utf8')
    if (index % 16 === 15) await yieldNow()
  }
  return data
}

/** Same bytes as `Buffer.from(content, 'utf8')`. A long meeting returns between slices. */
export async function utf8Buffer(content: string): Promise<Buffer> {
  const pieces = flatPieces(content)
  if (pieces) return bufferFromPieces(pieces)
  if (content.length <= CHUNK) return Buffer.from(content, 'utf8')
  const parts: Buffer[] = []
  for (let index = 0; index < content.length; ) {
    const end = textEnd(content, index)
    parts.push(Buffer.from(content.slice(index, end), 'utf8'))
    index = end
    await yieldNow()
  }
  const data = Buffer.allocUnsafe(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    part.copy(data, offset)
    offset += part.length
    await yieldNow()
  }
  return data
}

/** Same text as `Buffer.toString('utf8')`. A long meeting returns between slices. */
export async function utf8TextOffLoop(bytes: Uint8Array): Promise<string> {
  if (bytes.length <= CHUNK) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
  const parts: string[] = []
  for (let index = 0; index < bytes.length; ) {
    const end = byteEnd(bytes, index)
    parts.push(Buffer.from(bytes.buffer, bytes.byteOffset + index, end - index).toString('utf8'))
    index = end
    await yieldNow()
  }
  return joinTextOffLoop(parts)
}
async function concatYield(parts: Buffer[]): Promise<Buffer> {
  let length = 0
  for (const part of parts) length += part.length
  const out = Buffer.allocUnsafe(length)
  let offset = 0
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 8_192) {
      const end = Math.min(part.length, index + 8_192)
      part.copy(out, offset, index, end)
      offset += end - index
      await yieldNow()
    }
  }
  return out
}
export async function encryptUtf8Envelope(
  plain: Buffer,
  contentKey: Uint8Array,
  iv: Uint8Array,
  kLocal: string,
  kEscrow?: string
): Promise<Buffer> {
  const cipher = createCipheriv('aes-256-gcm', contentKey, iv)
  const blocks: Buffer[] = []
  for (let index = 0; index < plain.length; index += 32_768) {
    blocks.push(cipher.update(plain.subarray(index, Math.min(plain.length, index + 32_768))))
    await yieldNow()
  }
  blocks.push(cipher.final())
  const ciphertext = await concatYield(blocks)
  const encoded: Buffer[] = []
  const stride = 3 * 8_192
  for (let index = 0; index < ciphertext.length; index += stride) {
    const end = Math.min(ciphertext.length, index + stride)
    encoded.push(Buffer.from(ciphertext.subarray(index, end).toString('base64'), 'utf8'))
    await yieldNow()
  }
  const ct = await concatYield(encoded)
  const ivText = Buffer.from(iv).toString('base64')
  const tagText = cipher.getAuthTag().toString('base64')
  const prefix = Buffer.from(`{"v":2,"iv":${JSON.stringify(ivText)},"tag":${JSON.stringify(tagText)},"ct":"`, 'utf8')
  const suffix = Buffer.from(`","kLocal":${JSON.stringify(kLocal)}${typeof kEscrow === 'string' ? `,"kEscrow":${JSON.stringify(kEscrow)}` : ''}}`, 'utf8')
  const body = await concatYield([prefix, ct, suffix])
  const marker = Buffer.from('ATKENC2\n')
  const output = Buffer.allocUnsafe(marker.length + body.length)
  marker.copy(output, 0)
  for (let index = 0; index < body.length; index += 8_192) {
    body.copy(output, marker.length + index, index, Math.min(body.length, index + 8_192))
    await yieldNow()
  }
  return output
}
