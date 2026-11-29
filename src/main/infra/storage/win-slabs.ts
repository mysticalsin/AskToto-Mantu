import { createCipheriv, createDecipheriv, createHash } from 'node:crypto'
import { setImmediate } from 'node:timers'

/** Windows commits a multi-megabyte buffer on first touch. Speech bytes stay in 64KB slabs. */
const SLAB = 64 * 1024
const MARKER = Buffer.from('ATKENC2\n')
const warmedSlabs: Buffer[] = []

function allocSlab(): Buffer {
  return warmedSlabs.pop() ?? Buffer.allocUnsafe(SLAB)
}

/**
 * Commit `totalBytes` of 64KB slabs before a measured window. Empty in production:
 * the save path still allocates on first use. A discarded multi-megabyte buffer does
 * not pay for the next allocation; only these same pages do.
 */
export function warmSlabPool(totalBytes: number): void {
  if (process.platform !== 'win32' || !(totalBytes > 0)) return
  const need = Math.ceil(totalBytes / SLAB)
  while (warmedSlabs.length < need) {
    const slab = Buffer.allocUnsafe(SLAB)
    slab.fill(0)
    warmedSlabs.push(slab)
  }
}

export function takeSlab(size: number): Buffer {
  return size === SLAB ? allocSlab() : Buffer.allocUnsafe(size)
}

function turn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

export function slabParts(value: unknown): readonly Buffer[] | undefined {
  if (Array.isArray(value)) return value.every((part) => Buffer.isBuffer(part)) ? (value as Buffer[]) : undefined
  if (!value || typeof value !== 'object' || !('slabs' in value)) return undefined
  const slabs = (value as { slabs?: unknown }).slabs
  return Array.isArray(slabs) && slabs.every((part) => Buffer.isBuffer(part)) ? (slabs as Buffer[]) : undefined
}

export function isBufferList(value: Buffer | readonly Buffer[]): value is readonly Buffer[] {
  return Array.isArray(value)
}

export function isByteList(value: Uint8Array | readonly Uint8Array[]): value is readonly Uint8Array[] {
  return Array.isArray(value)
}

export function byteCount(data: Buffer | readonly Buffer[]): number {
  if (!isBufferList(data)) return data.length
  let total = 0
  for (const part of data) total += part.length
  return total
}

export function hashBytes(bytes: Buffer): string {
  const parts = slabParts(bytes)
  const hash = createHash('sha256')
  if (!parts) return hash.update(bytes).digest('hex')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}

function sliceParts(parts: readonly Buffer[], start: number, end: number): Buffer[] {
  const out: Buffer[] = []
  let cursor = 0
  for (const part of parts) {
    const next = cursor + part.length
    if (next > start && cursor < end) {
      const from = Math.max(0, start - cursor)
      const to = Math.min(part.length, end - cursor)
      out.push(from === 0 && to === part.length ? part : part.subarray(from, to))
    }
    cursor = next
    if (cursor >= end) break
  }
  return out
}

function copyRange(parts: readonly Uint8Array[], start: number, end: number): Buffer {
  const size = Math.max(0, end - start)
  const out = Buffer.allocUnsafe(size)
  let filled = 0
  let cursor = 0
  for (const part of parts) {
    const next = cursor + part.length
    if (next > start && cursor < end) {
      const from = Math.max(0, start - cursor)
      const to = Math.min(part.length, end - cursor)
      out.set(part.subarray(from, to), filled)
      filled += to - from
    }
    cursor = next
    if (cursor >= end) break
  }
  return out
}

/** A stand-in Buffer whose bytes live in slabs. Small slices are real buffers; the whole file is not. */
export function slabBuffer(parts: readonly Buffer[]): Buffer {
  let length = 0
  for (const part of parts) length += part.length
  const view = {
    length,
    byteLength: length,
    slabs: parts,
    subarray(start = 0, end = length): Buffer {
      const from = start < 0 ? 0 : start
      const to = end > length ? length : end
      return to - from > SLAB ? slabBuffer(sliceParts(parts, from, to)) : copyRange(parts, from, to)
    },
    slice(start = 0, end = length): Buffer {
      return view.subarray(start, end)
    },
    fill(value: number): unknown {
      for (const part of parts) part.fill(value)
      return view
    },
    equals(other: Uint8Array): boolean {
      if (other.length !== length) return false
      let cursor = 0
      for (const part of parts) {
        for (let index = 0; index < part.length; index++) if (part[index] !== other[cursor + index]) return false
        cursor += part.length
      }
      return true
    },
    toString(encoding: BufferEncoding = 'utf8', start = 0, end = length): string {
      return copyRange(parts, start, end).toString(encoding)
    },
  }
  return view as unknown as Buffer
}

function flushSlab(slabs: Buffer[], current: Buffer, used: number): { current: Buffer; used: number } {
  if (used === 0) return { current, used }
  slabs.push(used === SLAB ? current : current.subarray(0, used))
  return { current: allocSlab(), used: 0 }
}

/** UTF-8 of remembered pieces, in slabs small enough that Windows commits each one under the turn budget. */
export async function fillStringSlabs(pieces: readonly string[]): Promise<Buffer[]> {
  const slabs: Buffer[] = []
  let current: Buffer = allocSlab()
  let used = 0
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]
    if (piece.length === 0) continue
    let cursor = 0
    while (cursor < piece.length) {
      let end = Math.min(piece.length, cursor + 8_192)
      if (end < piece.length) {
        const tail = piece.charCodeAt(end - 1)
        if (tail >= 0xd800 && tail <= 0xdbff) end--
      }
      if (end <= cursor) end = Math.min(piece.length, cursor + 8_192)
      const slice = cursor === 0 && end === piece.length ? piece : piece.slice(cursor, end)
      const size = Buffer.byteLength(slice)
      if (size > SLAB) throw new Error('UTF-8 piece exceeds a slab.')
      if (used > 0 && used + size > SLAB) ({ current, used } = flushSlab(slabs, current, used))
      const written = current.write(slice, used, 'utf8')
      if (written !== size) throw new Error('UTF-8 slab write was short.')
      used += written
      cursor = end
    }
    if (index % 32 === 31) await turn()
  }
  ;({ current, used } = flushSlab(slabs, current, used))
  return slabs
}

export async function packBuffers(parts: readonly Buffer[]): Promise<Buffer[]> {
  const slabs: Buffer[] = []
  let current: Buffer = allocSlab()
  let used = 0
  for (const part of parts) {
    let offset = 0
    while (offset < part.length) {
      if (used === SLAB) ({ current, used } = flushSlab(slabs, current, used))
      const take = Math.min(SLAB - used, part.length - offset)
      part.copy(current, used, offset, offset + take)
      used += take
      offset += take
      if (used === SLAB) {
        ;({ current, used } = flushSlab(slabs, current, used))
        await turn()
      }
    }
  }
  ;({ current, used } = flushSlab(slabs, current, used))
  return slabs
}

async function base64Carry(blocks: readonly Buffer[]): Promise<Buffer[]> {
  const encoded: Buffer[] = []
  let carry = Buffer.alloc(0)
  const stride = 3 * 8_192
  for (const block of blocks) {
    const data = carry.length === 0 ? block : Buffer.concat([carry, block])
    const usable = data.length - (data.length % 3)
    for (let index = 0; index < usable; index += stride) {
      const end = Math.min(usable, index + stride)
      encoded.push(Buffer.from(data.subarray(index, end).toString('base64'), 'utf8'))
      await turn()
    }
    carry = usable === data.length ? Buffer.alloc(0) : Buffer.from(data.subarray(usable))
  }
  if (carry.length > 0) encoded.push(Buffer.from(carry.toString('base64'), 'utf8'))
  return encoded
}

/** Same envelope bytes as one buffer: AES-GCM is streamed, base64 keeps a 0–2 byte carry. */
export async function encryptSlabs(
  plain: readonly Buffer[],
  contentKey: Uint8Array,
  iv: Uint8Array,
  kLocal: string,
  kEscrow?: string
): Promise<Buffer[]> {
  const cipher = createCipheriv('aes-256-gcm', contentKey, iv)
  const blocks: Buffer[] = []
  for (const slab of plain) {
    for (let index = 0; index < slab.length; index += 32_768) {
      const chunk = slab.subarray(index, Math.min(slab.length, index + 32_768))
      if (chunk.length > 0) blocks.push(cipher.update(chunk))
      await turn()
    }
  }
  blocks.push(cipher.final())
  const ivText = Buffer.from(iv).toString('base64')
  const tagText = cipher.getAuthTag().toString('base64')
  const prefix = Buffer.from(`{"v":2,"iv":${JSON.stringify(ivText)},"tag":${JSON.stringify(tagText)},"ct":"`, 'utf8')
  const suffix = Buffer.from(
    `","kLocal":${JSON.stringify(kLocal)}${typeof kEscrow === 'string' ? `,"kEscrow":${JSON.stringify(kEscrow)}` : ''}}`,
    'utf8'
  )
  return [MARKER, prefix, ...(await base64Carry(blocks)), suffix]
}

function takeUtf8(data: Buffer): { text: string; pending: Buffer } {
  let end = data.length
  let index = data.length - 1
  let cont = 0
  while (index >= 0 && index >= data.length - 4 && (data[index] & 0xc0) === 0x80) {
    cont++
    index--
  }
  if (index >= 0 && data[index] >= 0xc0) {
    const lead = data[index]
    const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2
    if (cont + 1 < need) end = index
  }
  return {
    text: end > 0 ? data.toString('utf8', 0, end) : '',
    pending: end < data.length ? Buffer.from(data.subarray(end)) : Buffer.alloc(0),
  }
}

export async function textPieces(parts: readonly Uint8Array[]): Promise<string[]> {
  const out: string[] = []
  let pending: Buffer = Buffer.alloc(0)
  for (const part of parts) {
    if (part.length === 0 && pending.length === 0) continue
    const data = pending.length === 0 ? Buffer.from(part) : Buffer.concat([pending, part])
    const taken = takeUtf8(data)
    if (taken.text.length > 0) out.push(taken.text)
    pending = taken.pending
    await turn()
  }
  if (pending.length > 0) out.push(pending.toString('utf8'))
  return out
}

class Seq {
  private part = 0
  private offset = 0
  private walked = 0
  readonly length: number
  constructor(readonly parts: readonly Uint8Array[]) {
    let total = 0
    for (const item of parts) total += item.length
    this.length = total
  }

  at(index: number): number {
    if (index < 0 || index >= this.length) return -1
    if (index < this.walked) {
      this.part = 0
      this.offset = 0
      this.walked = 0
    }
    while (this.walked < index) {
      const item = this.parts[this.part]
      if (!item) return -1
      const room = item.length - this.offset
      if (room <= 0) {
        this.part++
        this.offset = 0
        continue
      }
      const skip = index - this.walked
      if (skip < room) {
        this.offset += skip
        this.walked = index
        break
      }
      this.walked += room
      this.part++
      this.offset = 0
    }
    return this.parts[this.part]?.[this.offset] ?? -1
  }

  copy(start: number, end: number): Buffer {
    return copyRange(this.parts, start, end)
  }
}

function isBase64Byte(byte: number): boolean {
  return (
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    (byte >= 0x30 && byte <= 0x39) ||
    byte === 0x2b ||
    byte === 0x2f
  )
}

export interface SlabEnvelope {
  kLocal: string
  iv: string
  tag: string
  ctStart: number
  ctEnd: number
}

/** Parse an ATKENC2 file held in slabs. Offsets are into the whole file, marker included. */
export async function readSlabEnvelope(parts: readonly Buffer[]): Promise<SlabEnvelope> {
  const bytes = new Seq(parts)
  let cursor = bytes.length >= MARKER.length && bytes.copy(0, MARKER.length).equals(MARKER) ? MARKER.length : 0
  const malformed = (): Error => new Error('malformed transcript envelope')
  const skipWs = async (): Promise<void> => {
    let steps = 0
    while (cursor < bytes.length) {
      const byte = bytes.at(cursor)
      if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) break
      cursor++
      if (++steps === 8_192) {
        steps = 0
        await turn()
      }
    }
  }
  const readString = (): string => {
    if (bytes.at(cursor) !== 0x22) throw malformed()
    const start = cursor
    cursor++
    while (cursor < bytes.length && bytes.at(cursor) !== 0x22) {
      if (bytes.at(cursor) === 0x5c) cursor++
      cursor++
      if (cursor - start > 16_384) throw malformed()
    }
    if (bytes.at(cursor) !== 0x22) throw malformed()
    cursor++
    return JSON.parse(bytes.copy(start, cursor).toString('utf8')) as string
  }
  await skipWs()
  if (bytes.at(cursor++) !== 0x7b) throw malformed()
  const seen = new Set<string>()
  const fields: { iv?: string; tag?: string; kLocal?: string; v?: number; ctStart?: number; ctEnd?: number } = {}
  for (;;) {
    await skipWs()
    if (bytes.at(cursor) === 0x7d) {
      cursor++
      await skipWs()
      if (cursor !== bytes.length) throw malformed()
      break
    }
    const key = readString()
    if (!key || seen.has(key)) throw malformed()
    seen.add(key)
    await skipWs()
    if (bytes.at(cursor++) !== 0x3a) throw malformed()
    await skipWs()
    if (key === 'v') {
      if (bytes.at(cursor++) !== 0x32) throw malformed()
      const next = bytes.at(cursor)
      if (next >= 0x30 && next <= 0x39) throw malformed()
      fields.v = 2
    } else if (key === 'ct') {
      if (bytes.at(cursor++) !== 0x22) throw malformed()
      const start = cursor
      let pad = 0
      let steps = 0
      while (cursor < bytes.length && bytes.at(cursor) !== 0x22) {
        const byte = bytes.at(cursor)
        if (byte === 0x3d) {
          if (++pad > 2) throw malformed()
        } else if (pad > 0 || !isBase64Byte(byte)) throw malformed()
        cursor++
        if (++steps === 4_096) {
          steps = 0
          await turn()
        }
      }
      if (bytes.at(cursor) !== 0x22) throw malformed()
      fields.ctStart = start
      fields.ctEnd = cursor
      cursor++
    } else {
      const value = readString()
      if (key === 'iv') fields.iv = value
      else if (key === 'tag') fields.tag = value
      else if (key === 'kLocal') fields.kLocal = value
      else if (key !== 'kEscrow') throw malformed()
    }
    await skipWs()
    if (bytes.at(cursor) === 0x2c) {
      cursor++
      continue
    }
    if (bytes.at(cursor) !== 0x7d) throw malformed()
  }
  if (
    fields.v !== 2 ||
    typeof fields.iv !== 'string' ||
    typeof fields.tag !== 'string' ||
    typeof fields.kLocal !== 'string' ||
    fields.ctStart === undefined ||
    fields.ctEnd === undefined
  )
    throw malformed()
  const keys = [...seen].sort().join(',')
  if (keys !== 'ct,iv,kLocal,tag,v' && keys !== 'ct,iv,kEscrow,kLocal,tag,v') throw malformed()
  return { kLocal: fields.kLocal, iv: fields.iv, tag: fields.tag, ctStart: fields.ctStart, ctEnd: fields.ctEnd }
}

export async function decryptSlabRange(
  parts: readonly Buffer[],
  ctStart: number,
  ctEnd: number,
  contentKey: Uint8Array,
  ivText: string,
  tagText: string
): Promise<Buffer[]> {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(ivText) || !/^[A-Za-z0-9+/]+={0,2}$/.test(tagText))
    throw new Error('malformed transcript envelope')
  const iv = Buffer.from(ivText, 'base64')
  const tag = Buffer.from(tagText, 'base64')
  if (iv.length !== 12 || tag.length !== 16) throw new Error('malformed transcript envelope')
  const decipher = createDecipheriv('aes-256-gcm', contentKey, iv)
  decipher.setAuthTag(tag)
  const bytes = new Seq(parts)
  const plain: Buffer[] = []
  for (let index = ctStart; index < ctEnd; ) {
    let next = Math.min(ctEnd, index + 32_768)
    if (next < ctEnd) next = index + Math.floor((next - index) / 4) * 4
    if (next <= index) next = ctEnd
    const chunk = Buffer.from(bytes.copy(index, next).toString('utf8'), 'base64')
    if (chunk.length > 0) plain.push(decipher.update(chunk))
    index = next
    await turn()
  }
  const tail = decipher.final()
  if (tail.length > 0) plain.push(tail)
  return plain
}
