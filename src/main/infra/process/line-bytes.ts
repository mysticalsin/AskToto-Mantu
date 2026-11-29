import { setImmediate } from 'node:timers/promises'
import type { SpeechProvenanceLimits } from '@shared/meeting-speech-contract'
import type { MeetingSpeechOperation, MeetingSpeechRequest, SpeechByteSlabs, SpeechPackedDecode } from './meeting-speech-protocol'
import { flatPieces, joinTextOffLoop, noteTurn } from '../storage/utf8-off-loop'

/** Slabs stay at one remembered piece. A multi-megabyte buffer commits in one Windows turn. */
const SLAB = 8_192
/** Windows batches stay small. Other platforms yield less often so the file budget holds. */
const LINE_BATCH = process.platform === 'win32' ? 8 : 32
const TEXT_BATCH = process.platform === 'win32' ? 8 : 32
const textOps = new Set<MeetingSpeechOperation>(['render', 'project', 'rewrite', 'decrypt-v2'])

export interface PreparedSpeechTransfer {
  input: MeetingSpeechRequest['input']
  transfers: ArrayBuffer[]
  bytes: number
}

function nodeLimit(limits: SpeechProvenanceLimits): number {
  return Math.min(Number.MAX_SAFE_INTEGER, 64 + limits.maxRecords * 64 + limits.maxWords * 16)
}

function ownedArrayBuffer(value: Uint8Array): ArrayBuffer | undefined {
  const buffer = value.buffer
  if (value.byteOffset === 0 && value.byteLength === buffer.byteLength && buffer instanceof ArrayBuffer) return buffer
  return undefined
}

function exactSlab(bytes: Buffer): Uint8Array {
  const owned = ownedArrayBuffer(bytes)
  if (owned && owned.byteLength === bytes.byteLength) return bytes
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

class SlabWriter {
  private readonly slabs: Buffer[] = []
  private current = Buffer.allocUnsafe(SLAB)
  private used = 0
  total = 0
  push(bytes: Buffer): void {
    this.total += bytes.length
    let offset = 0
    while (offset < bytes.length) {
      const take = Math.min(SLAB - this.used, bytes.length - offset)
      bytes.copy(this.current, this.used, offset, offset + take)
      this.used += take
      offset += take
      if (this.used === SLAB) this.flush()
    }
  }
  private flush(): void {
    if (this.used === 0) return
    this.slabs.push(this.used === SLAB ? this.current : Buffer.from(this.current.subarray(0, this.used)))
    this.current = Buffer.allocUnsafe(SLAB)
    this.used = 0
  }
  finish(): Uint8Array[] {
    this.flush()
    return this.slabs.map((slab) => exactSlab(slab))
  }
}

function transfersOf(slabs: SpeechByteSlabs, extra: ArrayBuffer[] = []): ArrayBuffer[] {
  const out = slabs.map((slab) => slab.buffer as ArrayBuffer)
  for (const buffer of extra) out.push(buffer)
  return out
}

function isSlabs(value: unknown): value is SpeechByteSlabs {
  return Array.isArray(value) && value.length > 0 && value.every((item) => item instanceof Uint8Array && ownedArrayBuffer(item) !== undefined)
}

/** The measured thread only copies one small line, or one remembered piece, into a slab. */
export function speechBytesCrossThread(operation: MeetingSpeechOperation, input: unknown): boolean {
  if (operation === 'render') return Array.isArray(input) && input.length > 24
  if (operation === 'decode' || operation === 'project') return typeof input === 'string' && input.length > SLAB
  if (operation === 'rewrite' && input && typeof input === 'object') {
    const record = input as { text?: unknown; lines?: unknown }
    return (typeof record.text === 'string' && record.text.length > SLAB) || (Array.isArray(record.lines) && record.lines.length > 24)
  }
  if (operation === 'encrypt-v2' && input && typeof input === 'object') {
    const content = (input as { content?: unknown }).content
    return typeof content === 'string' && content.length > SLAB
  }
  return false
}

async function pause(): Promise<void> {
  noteTurn('')
  await setImmediate()
}

function textEnd(text: string, start: number): number {
  let end = Math.min(text.length, start + SLAB)
  if (end < text.length && end > start) {
    const tail = text.charCodeAt(end - 1)
    if (tail >= 0xd800 && tail <= 0xdbff) end--
  }
  if (end <= start) end = Math.min(text.length, start + SLAB)
  return end
}

/** Each slab is a complete UTF-8 sequence. Remembered pieces are encoded; the parent rope is not walked. */
async function textToSlabs(text: string, maxBytes: number): Promise<Uint8Array[]> {
  const remembered = flatPieces(text)
  const pieces = remembered ? remembered.filter((piece) => piece.length > 0) : undefined
  const slabs: Uint8Array[] = []
  let total = 0
  const pushPiece = (piece: string): void => {
    if (piece.length === 0) return
    const slab = exactSlab(Buffer.from(piece, 'utf8'))
    slabs.push(slab)
    total += slab.byteLength
  }
  if (pieces) {
    let batch = ''
    for (let index = 0; index < pieces.length; index++) {
      if (index % TEXT_BATCH === 0) noteTurn('tb')
      const piece = pieces[index]
      if (batch.length > 0 && Buffer.byteLength(batch) + Buffer.byteLength(piece) > SLAB) {
        pushPiece(batch)
        batch = ''
      }
      batch += piece
      if (Buffer.byteLength(batch) >= SLAB) {
        pushPiece(batch)
        batch = ''
      }
      if (total > maxBytes) throw new Error('limit')
      if (index % TEXT_BATCH === TEXT_BATCH - 1) await pause()
    }
    if (batch.length > 0) noteTurn('tb')
    pushPiece(batch)
  } else {
    let slices = 0
    for (let index = 0; index < text.length; ) {
      if (slices % TEXT_BATCH === 0) noteTurn('tb')
      const end = textEnd(text, index)
      pushPiece(text.slice(index, end))
      if (total > maxBytes) throw new Error('limit')
      index = end
      if (++slices % TEXT_BATCH === 0) await pause()
    }
  }
  if (total > maxBytes) throw new Error('limit')
  return slabs
}

function slabsFromTextSync(text: string): Uint8Array[] {
  const slabs: Uint8Array[] = []
  for (let index = 0; index < text.length; ) {
    const end = textEnd(text, index)
    slabs.push(exactSlab(Buffer.from(text.slice(index, end), 'utf8')))
    index = end
  }
  return slabs
}

async function lineSlabs(values: readonly unknown[], maxBytes: number): Promise<Uint8Array[]> {
  const writer = new SlabWriter()
  const count = Buffer.allocUnsafe(4)
  count.writeUInt32LE(values.length)
  writer.push(count)
  for (let index = 0; index < values.length; index++) {
    if (index % LINE_BATCH === 0) noteTurn('lb')
    const json = JSON.stringify(values[index])
    if (typeof json !== 'string') throw new Error('limit')
    const body = Buffer.from(json, 'utf8')
    const head = Buffer.allocUnsafe(4)
    head.writeUInt32LE(body.length)
    writer.push(head)
    writer.push(body)
    if (writer.total > maxBytes) throw new Error('limit')
    if ((index + 1) % LINE_BATCH === 0 && index + 1 < values.length) await pause()
  }
  noteTurn('')
  return writer.finish()
}

function lineSlabsSync(values: readonly unknown[]): Uint8Array[] {
  const writer = new SlabWriter()
  const count = Buffer.allocUnsafe(4)
  count.writeUInt32LE(values.length)
  writer.push(count)
  for (const value of values) {
    const json = JSON.stringify(value)
    if (typeof json !== 'string') throw new Error('bad line frame')
    const body = Buffer.from(json, 'utf8')
    const head = Buffer.allocUnsafe(4)
    head.writeUInt32LE(body.length)
    writer.push(head)
    writer.push(body)
  }
  return writer.finish()
}

function concatSlabs(slabs: SpeechByteSlabs): Buffer {
  let total = 0
  for (const slab of slabs) total += slab.byteLength
  const out = Buffer.allocUnsafe(total)
  let offset = 0
  for (const slab of slabs) {
    out.set(slab, offset)
    offset += slab.byteLength
  }
  return out
}

class SlabReader {
  private slab = 0
  private offset = 0
  constructor(private readonly slabs: SpeechByteSlabs) {}
  read(size: number): Buffer {
    const out = Buffer.allocUnsafe(size)
    let filled = 0
    while (filled < size) {
      const current = this.slabs[this.slab]
      if (!current) throw new Error('bad line frame')
      const take = Math.min(size - filled, current.byteLength - this.offset)
      if (take <= 0) throw new Error('bad line frame')
      out.set(current.subarray(this.offset, this.offset + take), filled)
      filled += take
      this.offset += take
      if (this.offset === current.byteLength) {
        this.slab++
        this.offset = 0
      }
    }
    return out
  }
  done(): boolean {
    return this.slab >= this.slabs.length || (this.slab === this.slabs.length - 1 && this.offset === this.slabs[this.slab].byteLength)
  }
}

/** Parse framed line JSON. One line per turn on Windows so a batch cannot hide inside a coarse clock. */
export async function linesFromSlabs(slabs: SpeechByteSlabs): Promise<unknown[]> {
  const reader = new SlabReader(slabs)
  const count = reader.read(4).readUInt32LE(0)
  const out: unknown[] = []
  for (let index = 0; index < count; index++) {
    if (index % LINE_BATCH === 0) noteTurn('ul')
    const size = reader.read(4).readUInt32LE(0)
    out.push(JSON.parse(reader.read(size).toString('utf8')))
    if ((index + 1) % LINE_BATCH === 0 && index + 1 < count) await pause()
  }
  if (!reader.done()) throw new Error('bad line frame')
  noteTurn('')
  return out
}

export function linesFromSlabsSync(slabs: SpeechByteSlabs): unknown[] {
  const bytes = concatSlabs(slabs)
  if (bytes.length < 4) throw new Error('bad line frame')
  const count = bytes.readUInt32LE(0)
  const out: unknown[] = []
  let offset = 4
  for (let index = 0; index < count; index++) {
    if (offset + 4 > bytes.length) throw new Error('bad line frame')
    const size = bytes.readUInt32LE(offset)
    offset += 4
    const end = offset + size
    if (end > bytes.length) throw new Error('bad line frame')
    out.push(JSON.parse(bytes.toString('utf8', offset, end)))
    offset = end
  }
  if (offset !== bytes.length) throw new Error('bad line frame')
  return out
}

async function textFromSlabs(slabs: SpeechByteSlabs): Promise<string> {
  const parts: string[] = []
  for (let index = 0; index < slabs.length; index++) {
    if (index % TEXT_BATCH === 0) noteTurn('tx')
    parts.push(Buffer.from(slabs[index]).toString('utf8'))
    if (index % TEXT_BATCH === TEXT_BATCH - 1) await pause()
  }
  noteTurn('')
  await pause()
  return joinTextOffLoop(parts)
}

export async function prepareSpeechTransfer(
  operation: MeetingSpeechOperation,
  input: MeetingSpeechRequest['input'],
  limits: SpeechProvenanceLimits,
  maxInputBytes: number
): Promise<PreparedSpeechTransfer> {
  const limit = nodeLimit(limits)
  if (operation === 'render') {
    if (!Array.isArray(input) || input.length > limit) throw new Error('limit')
    const lineSlabsOut = await lineSlabs(input, maxInputBytes)
    return { input: { lineSlabs: lineSlabsOut }, transfers: transfersOf(lineSlabsOut), bytes: byteSize(lineSlabsOut) }
  }
  if (operation === 'decode' || operation === 'project') {
    if (typeof input !== 'string') throw new Error('limit')
    const textSlabs = await textToSlabs(input, maxInputBytes)
    return { input: { textSlabs }, transfers: transfersOf(textSlabs), bytes: byteSize(textSlabs) }
  }
  if (operation === 'rewrite') {
    const record = input as { text?: unknown; lines?: unknown }
    if (typeof record.text !== 'string' || !Array.isArray(record.lines) || record.lines.length > limit) throw new Error('limit')
    const textSlabs = record.text.length > SLAB ? await textToSlabs(record.text, maxInputBytes) : undefined
    const framed = record.lines.length > 24 ? await lineSlabs(record.lines, maxInputBytes) : undefined
    const next: MeetingSpeechRequest['input'] = {
      ...(textSlabs ? { textSlabs } : { text: record.text }),
      ...(framed ? { lineSlabs: framed } : { lines: record.lines as never })
    }
    const transfers = [...(textSlabs ? transfersOf(textSlabs) : []), ...(framed ? transfersOf(framed) : [])]
    const textBytes = textSlabs ? byteSize(textSlabs) : record.text.length
    return { input: next, transfers, bytes: textBytes + byteSize(framed ?? []) }
  }
  const record = input as {
    content?: unknown
    contentKey?: unknown
    iv?: unknown
    kLocal?: unknown
    kEscrow?: unknown
  }
  if (operation !== 'encrypt-v2') throw new Error('limit')
  if (typeof record.content !== 'string' || !(record.contentKey instanceof Uint8Array) || !(record.iv instanceof Uint8Array))
    throw new Error('limit')
  const contentKey = ownedArrayBuffer(record.contentKey) ? record.contentKey : exactSlab(Buffer.from(record.contentKey))
  const iv = ownedArrayBuffer(record.iv) ? record.iv : exactSlab(Buffer.from(record.iv))
  const contentSlabs = await textToSlabs(record.content, maxInputBytes)
  const next = {
    contentSlabs,
    contentKey,
    iv,
    kLocal: record.kLocal as string,
    ...(typeof record.kEscrow === 'string' ? { kEscrow: record.kEscrow } : {})
  }
  const keys = [contentKey.buffer as ArrayBuffer, iv.buffer as ArrayBuffer]
  return {
    input: next,
    transfers: transfersOf(contentSlabs, keys),
    bytes: byteSize(contentSlabs) + record.contentKey.byteLength + record.iv.byteLength
  }
}

function byteSize(slabs: SpeechByteSlabs): number {
  let total = 0
  for (const slab of slabs) total += slab.byteLength
  return total
}

export function inflateSpeechInput(operation: string, input: unknown): unknown {
  if (!input || typeof input !== 'object') return input
  const record = input as Record<string, unknown>
  if (operation === 'render' && isSlabs(record.lineSlabs) && Object.keys(record).length === 1) return linesFromSlabsSync(record.lineSlabs)
  if ((operation === 'decode' || operation === 'project') && isSlabs(record.textSlabs) && Object.keys(record).length === 1)
    return concatSlabs(record.textSlabs).toString('utf8')
  if (operation === 'rewrite' && (isSlabs(record.textSlabs) || isSlabs(record.lineSlabs))) {
    const text = isSlabs(record.textSlabs) ? concatSlabs(record.textSlabs).toString('utf8') : record.text
    const lines = isSlabs(record.lineSlabs) ? linesFromSlabsSync(record.lineSlabs) : record.lines
    return { text, lines }
  }
  if (operation === 'encrypt-v2' && isSlabs(record.contentSlabs)) {
    const content = concatSlabs(record.contentSlabs).toString('utf8')
    const next: Record<string, unknown> = {}
    for (const key of Object.keys(record)) if (key !== 'contentSlabs') next[key] = record[key]
    next.content = content
    return next
  }
  return input
}

/** Same bytes as inflateSpeechInput, but each line or piece returns to the event loop. */
export async function inflateSpeechInputOffLoop(operation: string, input: unknown): Promise<unknown> {
  if (!input || typeof input !== 'object') return input
  const record = input as Record<string, unknown>
  if (operation === 'render' && isSlabs(record.lineSlabs) && Object.keys(record).length === 1) {
    return linesFromSlabs(record.lineSlabs)
  }
  if ((operation === 'decode' || operation === 'project') && isSlabs(record.textSlabs) && Object.keys(record).length === 1) {
    return textFromSlabs(record.textSlabs)
  }
  if (operation === 'rewrite' && (isSlabs(record.textSlabs) || isSlabs(record.lineSlabs))) {
    const text = isSlabs(record.textSlabs) ? await textFromSlabs(record.textSlabs) : record.text
    const lines = isSlabs(record.lineSlabs) ? await linesFromSlabs(record.lineSlabs) : record.lines
    return { text, lines }
  }
  if (operation === 'encrypt-v2' && isSlabs(record.contentSlabs)) {
    const content = await textFromSlabs(record.contentSlabs)
    const next: Record<string, unknown> = {}
    for (const key of Object.keys(record)) if (key !== 'contentSlabs') next[key] = record[key]
    next.content = content
    return next
  }
  return input
}

export async function withInflatedInputOffLoop(raw: unknown): Promise<unknown> {
  if (!raw || typeof raw !== 'object') return raw
  const request = raw as { operation?: unknown; input?: unknown }
  if (typeof request.operation !== 'string') return raw
  const input = await inflateSpeechInputOffLoop(request.operation, request.input)
  return input === request.input ? raw : { ...request, input }
}

function packDecode(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const decoded = value as {
    ok?: unknown
    status?: unknown
    publicMarkdown?: unknown
    lines?: unknown
    clocks?: unknown
  }
  if (decoded.ok !== true || typeof decoded.publicMarkdown !== 'string') return value
  const lines = Array.isArray(decoded.lines) ? decoded.lines : undefined
  if (decoded.publicMarkdown.length <= SLAB && !(lines && lines.length > 24)) return value
  const packed: SpeechPackedDecode = {
    ok: true,
    status: decoded.status === 'valid' || decoded.status === 'absent' || decoded.status === 'unavailable' ? decoded.status : 'unavailable',
    publicSlabs: slabsFromTextSync(decoded.publicMarkdown)
  }
  if (decoded.status === 'valid' && lines && Array.isArray(decoded.clocks)) {
    packed.lineSlabs = lineSlabsSync(lines)
    packed.clockSlabs = lineSlabsSync(decoded.clocks)
  }
  return packed
}

/** Turn a large string or decoded meeting into transferable slabs. Runs in the worker. */
export function packSpeechValue(operation: string, value: unknown): unknown {
  if (typeof value === 'string' && value.length > SLAB && textOps.has(operation as MeetingSpeechOperation)) return slabsFromTextSync(value)
  if (operation === 'decode') return packDecode(value)
  return value
}

export function speechTransferList(value: unknown): ArrayBuffer[] {
  const out: ArrayBuffer[] = []
  const take = (item: unknown): void => {
    if (item instanceof Uint8Array) {
      const buffer = ownedArrayBuffer(item)
      if (buffer) out.push(buffer)
    } else if (isSlabs(item)) {
      for (const slab of item) {
        const buffer = ownedArrayBuffer(slab)
        if (buffer) out.push(buffer)
      }
    }
  }
  if (Array.isArray(value) || value instanceof Uint8Array) take(value)
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    take(record.publicSlabs)
    take(record.lineSlabs)
    take(record.clockSlabs)
    take(record.canonicalBytes)
  }
  return out
}

export async function materializeSpeechValue(operation: string, value: unknown): Promise<unknown> {
  if (textOps.has(operation as MeetingSpeechOperation) && isSlabs(value)) return textFromSlabs(value)
  if (operation !== 'decode' || !value || typeof value !== 'object' || !isSlabs((value as { publicSlabs?: unknown }).publicSlabs))
    return value
  const packed = value as SpeechPackedDecode
  const publicMarkdown = await textFromSlabs(packed.publicSlabs)
  if (packed.status !== 'valid') return { ok: true, status: packed.status, publicMarkdown }
  if (!isSlabs(packed.lineSlabs) || !isSlabs(packed.clockSlabs)) throw new Error('bad line frame')
  const clocks = await linesFromSlabs(packed.clockSlabs)
  if (!Array.isArray(clocks)) throw new Error('bad line frame')
  const lines = await linesFromSlabs(packed.lineSlabs)
  return { ok: true, status: 'valid', publicMarkdown, lines, clocks }
}

/** Compile the slab path before a measured event-loop window. */
export async function warmSpeechBytes(): Promise<void> {
  const framed = await lineSlabs([{ warm: true, text: 'bonjour' }], 1_000_000)
  await linesFromSlabs(framed)
  await textFromSlabs(slabsFromTextSync('bonjour team'))
}
