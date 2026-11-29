import { parentPort } from 'node:worker_threads'
import { performance } from 'node:perf_hooks'
import { createCipheriv, createDecipheriv } from 'node:crypto'
import { setImmediate } from 'node:timers'
import type {
  MeetingSpeechReply,
  MeetingSpeechRequest,
  MeetingSpeechResult
} from './infra/process/meeting-speech-protocol'
import {
  decodeMeetingSpeech,
  decodeMeetingSpeechOffLoop,
  encodeSpeechTranscript,
  encodeSpeechTranscriptOffLoop,
  projectMeetingSpeech,
  projectMeetingSpeechOffLoop,
  rewriteSpeechTranscript
} from './features/meetings/speech-provenance'
import type { TranscriptLine } from '@shared/transcript-line'
import { formatTranscript } from './features/meetings/transcript-format'
import { byteLengthRemembered, flatPieces, rememberPieces, traceLoop } from './infra/storage/utf8-off-loop'
import { canonicalizeIncrementalMeetingRecord } from './infra/storage/incremental-record-canonical'
function requestInputByteLength(
  operation: MeetingSpeechRequest['operation'],
  input: unknown,
  limits: MeetingSpeechRequest['policy']['limits'],
  byteLimit = Number.MAX_SAFE_INTEGER
): number {
  if (operation === 'canonical-record' && input && typeof input === 'object') {
    const value = input as { recordJson?: unknown }
    if (
      Object.keys(input).sort().join(',') === 'recordJson' &&
      value.recordJson instanceof Uint8Array &&
      value.recordJson.buffer instanceof ArrayBuffer &&
      value.recordJson.byteOffset === 0 &&
      value.recordJson.byteLength === value.recordJson.buffer.byteLength
    )
      return value.recordJson.byteLength
    return Number.POSITIVE_INFINITY
  }
  if (operation === 'decrypt-v2' && input && typeof input === 'object') {
    const value = input as { envelopeJson?: unknown; contentKey?: unknown; kLocal?: unknown }
    if (
      value.envelopeJson instanceof Uint8Array &&
      value.contentKey instanceof Uint8Array &&
      typeof value.kLocal === 'string'
    )
      return value.envelopeJson.byteLength + value.contentKey.byteLength + Buffer.byteLength(value.kLocal, 'utf8') + 64
  }
  if (operation === 'rewrap-v2' && input && typeof input === 'object') {
    const value = input as { envelopeJson?: unknown; kLocal?: unknown }
    if (value.envelopeJson instanceof Uint8Array && typeof value.kLocal === 'string')
      return value.envelopeJson.byteLength + Buffer.byteLength(value.kLocal, 'utf8') + 32
  }
  const stack: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }]
  const seen = new Set<object>()
  let size = 0
  let nodes = 0
  const nodeLimit = Math.min(Number.MAX_SAFE_INTEGER, 64 + limits.maxRecords * 64 + limits.maxWords * 16)
  while (stack.length) {
    const { value, depth } = stack.pop()!
    if (++nodes > nodeLimit || depth > 16) return Number.POSITIVE_INFINITY
    if (typeof value === 'string') size += Buffer.byteLength(value, 'utf8') + 2
    else if (typeof value === 'number') size += Number.isFinite(value) ? String(value).length : Number.POSITIVE_INFINITY
    else if (typeof value === 'boolean') size += value ? 4 : 5
    else if (value === null) size += 4
    else if (value === undefined) continue
    else if (value instanceof Uint8Array) size += value.byteLength
    else if (Array.isArray(value)) {
      if (seen.has(value)) return Number.POSITIVE_INFINITY
      seen.add(value)
      if (value.length > nodeLimit - nodes - stack.length || size + 2 + value.length > byteLimit)
        return Number.POSITIVE_INFINITY
      size += 2 + value.length
      for (const item of value) stack.push({ value: item, depth: depth + 1 })
    } else if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      if (seen.has(value)) return Number.POSITIVE_INFINITY
      seen.add(value)
      size += 2
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue
        size += Buffer.byteLength(key, 'utf8') + 3
        if (size > byteLimit) return Number.POSITIVE_INFINITY
        if (nodes + stack.length >= nodeLimit) return Number.POSITIVE_INFINITY
        stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 })
      }
    } else return Number.POSITIVE_INFINITY
    if (!Number.isFinite(size)) return size
  }
  return size
}

function canonicalResultByteLength(value: unknown): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return Number.POSITIVE_INFINITY
  const canonical = value as {
    identityKey?: unknown
    sha256?: unknown
    canonicalBytes?: unknown
    canonicalByteLength?: unknown
    wordCount?: unknown
    linePayloadBytes?: unknown
    clock?: unknown
  }
  const keys = Object.keys(value).sort().join(',')
  if (
    keys !== 'canonicalByteLength,canonicalBytes,clock,identityKey,linePayloadBytes,sha256,wordCount' ||
    typeof canonical.identityKey !== 'string' ||
    typeof canonical.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(canonical.sha256) ||
    typeof canonical.clock !== 'string' ||
    !Number.isSafeInteger(canonical.wordCount) ||
    !Number.isSafeInteger(canonical.linePayloadBytes) ||
    !(canonical.canonicalBytes instanceof Uint8Array) ||
    canonical.canonicalBytes.byteOffset !== 0 ||
    canonical.canonicalBytes.byteLength !== canonical.canonicalBytes.buffer.byteLength ||
    canonical.canonicalByteLength !== canonical.canonicalBytes.byteLength
  )
    return Number.POSITIVE_INFINITY
  const metadataBytes =
    Buffer.byteLength(canonical.identityKey, 'utf8') +
    Buffer.byteLength(canonical.sha256, 'utf8') +
    Buffer.byteLength(canonical.clock, 'utf8') +
    String(canonical.wordCount).length +
    String(canonical.linePayloadBytes).length +
    String(canonical.canonicalByteLength).length +
    32
  const size = canonical.canonicalBytes.byteLength + metadataBytes
  return Number.isSafeInteger(size) ? size : Number.POSITIVE_INFINITY
}

function policyValid(policy: MeetingSpeechRequest['policy']): boolean {
  const keys = ['maxFieldBytes', 'maxPayloadBytes', 'maxRecordBytes', 'maxRecords', 'maxWords']
  return Boolean(
    policy &&
      Object.keys(policy).sort().join(',') ===
        'limits,maxInputBytes,maxOutputBytes,operationDeadlineMs,shutdownDeadlineMs' &&
      policy.limits &&
      Object.keys(policy.limits).sort().join(',') === keys.join(',') &&
      Object.values(policy.limits).every((n) => Number.isSafeInteger(n) && n > 0) &&
      [policy.maxInputBytes, policy.maxOutputBytes, policy.operationDeadlineMs, policy.shutdownDeadlineMs].every(
        (n) => Number.isSafeInteger(n) && n > 0
      )
  )
}

export function processMeetingSpeechRequest(raw: unknown): MeetingSpeechReply | null {
  if (!raw || typeof raw !== 'object') return null
  const request = raw as Partial<MeetingSpeechRequest>
  if (
    request.protocol !== 1 ||
    Object.keys(request).sort().join(',') !== 'generation,id,input,operation,policy,protocol' ||
    !Number.isSafeInteger(request.id) ||
    !Number.isSafeInteger(request.generation) ||
    !['render', 'decode', 'rewrite', 'project', 'canonical-record', 'encrypt-v2', 'decrypt-v2', 'rewrap-v2'].includes(
      String(request.operation)
    ) ||
    !policyValid(request.policy as MeetingSpeechRequest['policy'])
  )
    return null
  const { id, generation, operation, policy, input } = request as MeetingSpeechRequest
  const failure = (code: 'INVALID_REQUEST' | 'RESOURCE_LIMIT' | 'CODEC_FAILURE'): MeetingSpeechReply => ({
    protocol: 1,
    id,
    generation,
    result: { ok: false, code }
  })
  if (requestInputByteLength(operation, input, policy.limits, policy.maxInputBytes) > policy.maxInputBytes)
    return failure('RESOURCE_LIMIT')
  try {
    let value: Extract<MeetingSpeechResult, { ok: true }>['value']
    if (operation === 'render') {
      if (!Array.isArray(input)) return failure('INVALID_REQUEST')
      value = input.some((line) => Boolean(line && typeof line === 'object' && 'speech' in line && line.speech))
        ? encodeSpeechTranscript(input, policy.limits)
        : formatTranscript(input)
    } else if (operation === 'decode') {
      if (typeof input !== 'string') return failure('INVALID_REQUEST')
      value = decodeMeetingSpeech(input, policy.limits)
    } else if (operation === 'project') {
      if (typeof input !== 'string') return failure('INVALID_REQUEST')
      const projected = projectMeetingSpeech(input)
      if (!projected.ok) return failure('CODEC_FAILURE')
      value = projected.publicMarkdown
    } else if (operation === 'rewrite') {
      if (!input || typeof input !== 'object' || Array.isArray(input) || !('text' in input) || !('lines' in input))
        return failure('INVALID_REQUEST')
      const requestInput = input as { text: string; lines: import('@shared/transcript-line').TranscriptLine[] }
      if (typeof requestInput.text !== 'string' || !Array.isArray(requestInput.lines)) return failure('INVALID_REQUEST')
      value = rewriteSpeechTranscript(requestInput.text, requestInput.lines, policy.limits)
    } else if (operation === 'canonical-record') {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('INVALID_REQUEST')
      const recordInput = input as { recordJson?: unknown }
      if (
        Object.keys(input).sort().join(',') !== 'recordJson' ||
        !(recordInput.recordJson instanceof Uint8Array) ||
        !(recordInput.recordJson.buffer instanceof ArrayBuffer) ||
        recordInput.recordJson.byteOffset !== 0 ||
        recordInput.recordJson.byteLength !== recordInput.recordJson.buffer.byteLength
      )
        return failure('INVALID_REQUEST')
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(recordInput.recordJson)
      const canonical = canonicalizeIncrementalMeetingRecord(JSON.parse(decoded), policy.limits, policy.maxInputBytes)
      if (!canonical.ok)
        return failure(
          canonical.reason === 'RESOURCE_LIMIT' || canonical.reason === 'INVALID_LIMITS'
            ? 'RESOURCE_LIMIT'
            : 'INVALID_REQUEST'
        )
      value = canonical.value
    } else if (operation === 'encrypt-v2') {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('INVALID_REQUEST')
      const envelopeInput = input as {
        content: unknown
        contentKey: unknown
        iv: unknown
        kLocal: unknown
        kEscrow?: unknown
      }
      if (
        Object.keys(input).sort().join(',') !== 'content,contentKey,iv,kLocal' &&
        Object.keys(input).sort().join(',') !== 'content,contentKey,iv,kEscrow,kLocal'
      )
        return failure('INVALID_REQUEST')
      if (
        typeof envelopeInput.content !== 'string' ||
        !(envelopeInput.contentKey instanceof Uint8Array) ||
        envelopeInput.contentKey.byteLength !== 32 ||
        !(envelopeInput.iv instanceof Uint8Array) ||
        envelopeInput.iv.byteLength !== 12 ||
        typeof envelopeInput.kLocal !== 'string' ||
        (envelopeInput.kEscrow !== undefined && typeof envelopeInput.kEscrow !== 'string')
      )
        return failure('INVALID_REQUEST')
      try {
        const cipher = createCipheriv('aes-256-gcm', envelopeInput.contentKey, envelopeInput.iv)
        const ciphertext = Buffer.concat([cipher.update(envelopeInput.content, 'utf8'), cipher.final()])
        const envelope = {
          v: 2,
          iv: Buffer.from(envelopeInput.iv).toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
          ct: ciphertext.toString('base64'),
          kLocal: envelopeInput.kLocal,
          ...(typeof envelopeInput.kEscrow === 'string' ? { kEscrow: envelopeInput.kEscrow } : {})
        }
        const json = Buffer.from(JSON.stringify(envelope), 'utf8')
        const output = new Uint8Array(Buffer.byteLength('ATKENC2\n') + json.byteLength)
        output.set(Buffer.from('ATKENC2\n'), 0)
        output.set(json, Buffer.byteLength('ATKENC2\n'))
        value = output
      } finally {
        envelopeInput.contentKey.fill(0)
        envelopeInput.iv.fill(0)
      }
    } else if (operation === 'decrypt-v2') {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('INVALID_REQUEST')
      const decryptInput = input as { envelopeJson: unknown; contentKey: unknown; kLocal: unknown }
      if (
        Object.keys(input).sort().join(',') !== 'contentKey,envelopeJson,kLocal' ||
        !(decryptInput.envelopeJson instanceof Uint8Array) ||
        !(decryptInput.contentKey instanceof Uint8Array) ||
        decryptInput.contentKey.byteLength !== 32 ||
        typeof decryptInput.kLocal !== 'string'
      )
        return failure('INVALID_REQUEST')
      try {
        const envelope = JSON.parse(Buffer.from(decryptInput.envelopeJson).toString('utf8')) as {
          v?: unknown
          iv?: unknown
          tag?: unknown
          ct?: unknown
          kLocal?: unknown
          kEscrow?: unknown
        }
        const keys = Object.keys(envelope).sort().join(',')
        if (
          (keys !== 'ct,iv,kLocal,tag,v' && keys !== 'ct,iv,kEscrow,kLocal,tag,v') ||
          envelope.v !== 2 ||
          typeof envelope.iv !== 'string' ||
          typeof envelope.tag !== 'string' ||
          typeof envelope.ct !== 'string' ||
          typeof envelope.kLocal !== 'string' ||
          envelope.kLocal !== decryptInput.kLocal ||
          (envelope.kEscrow !== undefined && typeof envelope.kEscrow !== 'string') ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.iv) ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.tag) ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(envelope.ct)
        )
          return failure('INVALID_REQUEST')
        const iv = Buffer.from(envelope.iv, 'base64')
        const tag = Buffer.from(envelope.tag, 'base64')
        if (iv.byteLength !== 12 || tag.byteLength !== 16) return failure('INVALID_REQUEST')
        const ciphertext = Buffer.from(envelope.ct, 'base64')
        const decipher = createDecipheriv('aes-256-gcm', decryptInput.contentKey, iv)
        decipher.setAuthTag(tag)
        value = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
      } finally {
        decryptInput.contentKey.fill(0)
      }
    } else {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('INVALID_REQUEST')
      const rewrapInput = input as { envelopeJson: unknown; kLocal: unknown }
      if (
        Object.keys(input).sort().join(',') !== 'envelopeJson,kLocal' ||
        !(rewrapInput.envelopeJson instanceof Uint8Array) ||
        typeof rewrapInput.kLocal !== 'string'
      )
        return failure('INVALID_REQUEST')
      const envelope = JSON.parse(Buffer.from(rewrapInput.envelopeJson).toString('utf8')) as Record<string, unknown>
      const keys = Object.keys(envelope).sort().join(',')
      if (
        (keys !== 'ct,iv,kLocal,tag,v' && keys !== 'ct,iv,kEscrow,kLocal,tag,v') ||
        envelope.v !== 2 ||
        typeof envelope.iv !== 'string' ||
        typeof envelope.tag !== 'string' ||
        typeof envelope.ct !== 'string' ||
        typeof envelope.kLocal !== 'string' ||
        (envelope.kEscrow !== undefined && typeof envelope.kEscrow !== 'string') ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.iv) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.tag) ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(envelope.ct)
      )
        return failure('INVALID_REQUEST')
      envelope.kLocal = rewrapInput.kLocal
      value = Uint8Array.from(Buffer.from(JSON.stringify(envelope), 'utf8'))
    }
    const outputBytes =
      operation === 'canonical-record'
        ? canonicalResultByteLength(value)
        : value instanceof Uint8Array
          ? value.byteLength
          : typeof value === 'string'
            ? Buffer.byteLength(value, 'utf8')
            : requestInputByteLength(operation, value, policy.limits, policy.maxOutputBytes)
    if (outputBytes > policy.maxOutputBytes) return failure('RESOURCE_LIMIT')
    return { protocol: 1, id, generation, result: { ok: true, value } }
  } catch {
    return failure('CODEC_FAILURE')
  }
}
function yieldNow(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
async function byteLengthOffLoop(text: string): Promise<number> {
  const known = await byteLengthRemembered(text)
  if (known !== undefined) return known
  let size = 0
  for (let index = 0; index < text.length; ) {
    let end = Math.min(text.length, index + 8_192)
    if (end < text.length) {
      const tail = text.charCodeAt(end - 1)
      if (tail >= 0xd800 && tail <= 0xdbff) end--
      if (end <= index) end = Math.min(text.length, index + 8_192)
    }
    size += Buffer.byteLength(text.slice(index, end), 'utf8')
    index = end
    await yieldNow()
  }
  return size
}

function largeSpeechRequest(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const request = raw as { operation?: unknown; input?: unknown }
  if (request.operation === 'render') return Array.isArray(request.input) && request.input.length > 24
  if (request.operation === 'decode' || request.operation === 'project')
    return typeof request.input === 'string' && request.input.length > 8_192
  if (!request.input || typeof request.input !== 'object') return false
  const input = request.input as { content?: unknown; envelopeJson?: unknown }
  if (request.operation === 'encrypt-v2') return typeof input.content === 'string' && input.content.length > 32_768
  if (request.operation === 'decrypt-v2')
    return input.envelopeJson instanceof Uint8Array && input.envelopeJson.byteLength > 100_000
  return false
}

async function countedSliceBytes(
  operation: MeetingSpeechRequest['operation'],
  lines: unknown[],
  limits: MeetingSpeechRequest['policy']['limits'],
  byteLimit: number
): Promise<number> {
  let size = 2 + lines.length
  let slowest = 0
  for (let index = 0; index < lines.length; index += 8) {
    const slice = lines.slice(index, index + 8)
    const started = performance.now()
    const part = requestInputByteLength(operation, slice, limits, byteLimit)
    if (performance.now() - started > slowest) slowest = performance.now() - started
    if (!Number.isFinite(part)) return part
    size += part - (2 + slice.length)
    if (size > byteLimit) return size
    await yieldNow()
  }
  if (process.env.METIS_LOOP_DEBUG === '1' && slowest > 5) console.log('count-max', slowest.toFixed(1), lines.length)
  return size
}
async function joinStrings(parts: string[]): Promise<string> {
  let out = ''
  for (let index = 0; index < parts.length; index++) {
    out += parts[index]
    if (parts[index].length > 4_096 || index % 24 === 23) await yieldNow()
  }
  rememberPieces(out, parts)
  return out
}

async function concatBuffers(parts: Buffer[]): Promise<Buffer> {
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

async function base64Buffer(bytes: Buffer): Promise<Buffer> {
  const parts: Buffer[] = []
  // Chunks except the tail are multiples of 3 bytes, so concatenated base64 matches one shot.
  const stride = 3 * 8_192
  for (let index = 0; index < bytes.length; index += stride) {
    const end = Math.min(bytes.length, index + stride)
    parts.push(Buffer.from(bytes.subarray(index, end).toString('base64'), 'utf8'))
    await yieldNow()
  }
  return concatBuffers(parts)
}



async function sealEnvelopeOffLoop(
  content: string,
  contentKey: Uint8Array,
  iv: Uint8Array,
  kLocal: string,
  kEscrow?: string
): Promise<Uint8Array> {
  const cipher = createCipheriv('aes-256-gcm', contentKey, iv)
  const parts: Buffer[] = []
  const pieces = flatPieces(content) ?? [content]
  let pending = ''
  for (let index = 0; index < pieces.length; index++) {
    pending += pieces[index]
    if (pending.length < 32_768 && index !== pieces.length - 1) continue
    const started = performance.now()
    parts.push(cipher.update(pending, 'utf8'))
    if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - started > 5) console.log('seal-turn', (performance.now() - started).toFixed(1), pending.length)
    pending = ''
    await yieldNow()
  }
  const finalStarted = performance.now()
  parts.push(cipher.final())
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - finalStarted > 5) console.log('seal-final', (performance.now() - finalStarted).toFixed(1))
  const ciphertext = await concatBuffers(parts)
  const ct = await base64Buffer(ciphertext)
  const ivText = Buffer.from(iv).toString('base64')
  const tagText = cipher.getAuthTag().toString('base64')
  const prefix = Buffer.from(`{"v":2,"iv":${JSON.stringify(ivText)},"tag":${JSON.stringify(tagText)},"ct":"`, 'utf8')
  const suffix = Buffer.from(`","kLocal":${JSON.stringify(kLocal)}${typeof kEscrow === 'string' ? `,"kEscrow":${JSON.stringify(kEscrow)}` : ''}}`, 'utf8')
  const encoded = await concatBuffers([prefix, ct, suffix])
  const marker = Buffer.from('ATKENC2\n')
  const allocStarted = performance.now()
  const output = new Uint8Array(marker.length + encoded.byteLength)
  if (process.env.METIS_LOOP_DEBUG === '1' && performance.now() - allocStarted > 5) console.log('seal-alloc', (performance.now() - allocStarted).toFixed(1), output.byteLength)
  output.set(marker, 0)
  for (let index = 0; index < encoded.byteLength; index += 8_192) {
    output.set(encoded.subarray(index, index + 8_192), marker.length + index)
    await yieldNow()
  }
  return output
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

async function readFlatEnvelope(bytes: Uint8Array): Promise<{
  iv: string
  tag: string
  kLocal: string
  kEscrow?: string
  ctStart: number
  ctEnd: number
} | null> {
  let cursor = 0
  const skipWs = async (): Promise<void> => {
    let steps = 0
    while (
      cursor < bytes.length &&
      (bytes[cursor] === 0x20 || bytes[cursor] === 0x09 || bytes[cursor] === 0x0a || bytes[cursor] === 0x0d)
    ) {
      cursor++
      if (++steps === 8_192) {
        steps = 0
        await yieldNow()
      }
    }
  }
  const readString = (): string | null => {
    if (bytes[cursor] !== 0x22) return null
    const start = cursor
    cursor++
    while (cursor < bytes.length && bytes[cursor] !== 0x22) {
      if (bytes[cursor] === 0x5c) cursor++
      cursor++
      if (cursor - start > 16_384) return null
    }
    if (bytes[cursor] !== 0x22) return null
    cursor++
    return JSON.parse(Buffer.from(bytes.subarray(start, cursor)).toString('utf8')) as string
  }
  await skipWs()
  if (bytes[cursor++] !== 0x7b) return null
  const seen = new Set<string>()
  const fields: { iv?: string; tag?: string; kLocal?: string; kEscrow?: string; v?: number; ctStart?: number; ctEnd?: number } =
    {}
  for (;;) {
    await skipWs()
    if (bytes[cursor] === 0x7d) {
      cursor++
      await skipWs()
      if (cursor !== bytes.length) return null
      break
    }
    const key = readString()
    if (!key || seen.has(key)) return null
    seen.add(key)
    await skipWs()
    if (bytes[cursor++] !== 0x3a) return null
    await skipWs()
    if (key === 'v') {
      if (bytes[cursor++] !== 0x32) return null
      if (cursor < bytes.length && bytes[cursor] >= 0x30 && bytes[cursor] <= 0x39) return null
      fields.v = 2
    } else if (key === 'ct') {
      if (bytes[cursor++] !== 0x22) return null
      const start = cursor
      let pad = 0
      let steps = 0
      while (cursor < bytes.length && bytes[cursor] !== 0x22) {
        const byte = bytes[cursor]
        if (byte === 0x3d) {
          if (++pad > 2) return null
        } else if (pad > 0 || !isBase64Byte(byte)) return null
        cursor++
        if (++steps === 8_192) {
          steps = 0
          await yieldNow()
        }
      }
      if (bytes[cursor] !== 0x22) return null
      fields.ctStart = start
      fields.ctEnd = cursor
      cursor++
    } else {
      const value = readString()
      if (value === null) return null
      if (key === 'iv') fields.iv = value
      else if (key === 'tag') fields.tag = value
      else if (key === 'kLocal') fields.kLocal = value
      else if (key === 'kEscrow') fields.kEscrow = value
      else return null
    }
    await skipWs()
    if (bytes[cursor] === 0x2c) {
      cursor++
      continue
    }
    if (bytes[cursor] !== 0x7d) return null
  }
  if (
    fields.v !== 2 ||
    typeof fields.iv !== 'string' ||
    typeof fields.tag !== 'string' ||
    typeof fields.kLocal !== 'string' ||
    fields.ctStart === undefined ||
    fields.ctEnd === undefined
  )
    return null
  const keys = [...seen].sort().join(',')
  if (keys !== 'ct,iv,kLocal,tag,v' && keys !== 'ct,iv,kEscrow,kLocal,tag,v') return null
  return { iv: fields.iv, tag: fields.tag, kLocal: fields.kLocal, kEscrow: fields.kEscrow, ctStart: fields.ctStart, ctEnd: fields.ctEnd }
}

async function base64FromAscii(bytes: Uint8Array, start: number, end: number): Promise<Buffer> {
  const parts: Buffer[] = []
  for (let index = start; index < end; ) {
    let next = Math.min(end, index + 32_768)
    if (next < end) next = index + Math.floor((next - index) / 4) * 4
    if (next <= index) next = end
    parts.push(Buffer.from(Buffer.from(bytes.subarray(index, next)).toString('utf8'), 'base64'))
    index = next
    await yieldNow()
  }
  return concatBuffers(parts)
}

export async function processMeetingSpeechRequestOffLoop(raw: unknown): Promise<MeetingSpeechReply | null> {
  if (!largeSpeechRequest(raw)) return processMeetingSpeechRequest(raw)
  const request = raw as MeetingSpeechRequest
  if (
    request.protocol !== 1 ||
    !Number.isSafeInteger(request.id) ||
    !Number.isSafeInteger(request.generation) ||
    !policyValid(request.policy)
  )
    return processMeetingSpeechRequest(raw)
  const failure = (code: 'INVALID_REQUEST' | 'RESOURCE_LIMIT' | 'CODEC_FAILURE'): MeetingSpeechReply => ({
    protocol: 1,
    id: request.id,
    generation: request.generation,
    result: { ok: false, code }
  })
  try {
    if (request.operation === 'render' && Array.isArray(request.input)) {
      const inputBytes = await countedSliceBytes(
        'render',
        request.input,
        request.policy.limits,
        request.policy.maxInputBytes
      )
      if (inputBytes > request.policy.maxInputBytes) return failure('RESOURCE_LIMIT')
      const speech = request.input.some(
        (line) => Boolean(line && typeof line === 'object' && 'speech' in line && line.speech)
      )
      const value = speech
        ? await encodeSpeechTranscriptOffLoop(request.input as TranscriptLine[], request.policy.limits)
        : formatTranscript(request.input as TranscriptLine[])
      if ((await byteLengthOffLoop(value)) > request.policy.maxOutputBytes) return failure('RESOURCE_LIMIT')
      return { protocol: 1, id: request.id, generation: request.generation, result: { ok: true, value } }
    }
    if (request.operation === 'project' && typeof request.input === 'string') {
      if ((await byteLengthOffLoop(request.input)) > request.policy.maxInputBytes) return failure('RESOURCE_LIMIT')
      const projected = await projectMeetingSpeechOffLoop(request.input)
      if (!projected.ok) return failure('CODEC_FAILURE')
      if ((await byteLengthOffLoop(projected.publicMarkdown)) > request.policy.maxOutputBytes)
        return failure('RESOURCE_LIMIT')
      return {
        protocol: 1,
        id: request.id,
        generation: request.generation,
        result: { ok: true, value: projected.publicMarkdown }
      }
    }
    if (request.operation === 'decode' && typeof request.input === 'string') {
      if ((await byteLengthOffLoop(request.input)) + 2 > request.policy.maxInputBytes) return failure('RESOURCE_LIMIT')
      const value = await decodeMeetingSpeechOffLoop(request.input, request.policy.limits)
      const lines = value.ok && value.status === 'valid' ? value.lines : []
      const outputBytes = lines.length
        ? await traceLoop('count-bytes', () => countedSliceBytes('decode', lines, request.policy.limits, request.policy.maxOutputBytes))
        : requestInputByteLength('decode', value, request.policy.limits, request.policy.maxOutputBytes)
      if (outputBytes > request.policy.maxOutputBytes) return failure('RESOURCE_LIMIT')
      return { protocol: 1, id: request.id, generation: request.generation, result: { ok: true, value } }
    }
    if (request.operation === 'encrypt-v2') {
      const input = request.input as {
        content?: unknown
        contentKey?: unknown
        iv?: unknown
        kLocal?: unknown
        kEscrow?: unknown
      }
      if (
        !input ||
        typeof input !== 'object' ||
        (Object.keys(input).sort().join(',') !== 'content,contentKey,iv,kLocal' &&
          Object.keys(input).sort().join(',') !== 'content,contentKey,iv,kEscrow,kLocal') ||
        typeof input.content !== 'string' ||
        !(input.contentKey instanceof Uint8Array) ||
        input.contentKey.byteLength !== 32 ||
        !(input.iv instanceof Uint8Array) ||
        input.iv.byteLength !== 12 ||
        typeof input.kLocal !== 'string' ||
        (input.kEscrow !== undefined && typeof input.kEscrow !== 'string')
      )
        return failure('INVALID_REQUEST')
      try {
        const value = await sealEnvelopeOffLoop(
          input.content,
          input.contentKey,
          input.iv,
          input.kLocal,
          typeof input.kEscrow === 'string' ? input.kEscrow : undefined
        )
        if (value.byteLength > request.policy.maxOutputBytes) return failure('RESOURCE_LIMIT')
        return { protocol: 1, id: request.id, generation: request.generation, result: { ok: true, value } }
      } finally {
        input.contentKey.fill(0)
        input.iv.fill(0)
      }
    }
    if (request.operation === 'decrypt-v2') {
      const input = request.input as { envelopeJson?: unknown; contentKey?: unknown; kLocal?: unknown }
      if (
        !input ||
        typeof input !== 'object' ||
        Object.keys(input).sort().join(',') !== 'contentKey,envelopeJson,kLocal' ||
        !(input.envelopeJson instanceof Uint8Array) ||
        !(input.contentKey instanceof Uint8Array) ||
        input.contentKey.byteLength !== 32 ||
        typeof input.kLocal !== 'string'
      )
        return failure('INVALID_REQUEST')
      try {
        const envelope = await readFlatEnvelope(input.envelopeJson)
        if (
          !envelope ||
          envelope.kLocal !== input.kLocal ||
          (envelope.kEscrow !== undefined && typeof envelope.kEscrow !== 'string') ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.iv) ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.tag)
        )
          return failure('INVALID_REQUEST')
        const iv = Buffer.from(envelope.iv, 'base64')
        const tag = Buffer.from(envelope.tag, 'base64')
        if (iv.byteLength !== 12 || tag.byteLength !== 16) return failure('INVALID_REQUEST')
        const ciphertext = await base64FromAscii(input.envelopeJson, envelope.ctStart, envelope.ctEnd)
        const decipher = createDecipheriv('aes-256-gcm', input.contentKey, iv)
        decipher.setAuthTag(tag)
        const plainParts: Buffer[] = []
        for (let index = 0; index < ciphertext.length; index += 32_768) {
          plainParts.push(decipher.update(ciphertext.subarray(index, index + 32_768)))
          await yieldNow()
        }
        plainParts.push(decipher.final())
        const plain = await concatBuffers(plainParts)
        const plainPartsText: string[] = []
        for (let index = 0; index < plain.length; ) {
          let end = Math.min(plain.length, index + 8_192)
          while (end < plain.length && (plain[end] & 0xc0) === 0x80) end--
          if (end <= index) end = Math.min(plain.length, index + 8_192)
          plainPartsText.push(plain.toString('utf8', index, end))
          index = end
          await yieldNow()
        }
        const value = await joinStrings(plainPartsText)
        if ((await byteLengthOffLoop(value)) > request.policy.maxOutputBytes) return failure('RESOURCE_LIMIT')
        return { protocol: 1, id: request.id, generation: request.generation, result: { ok: true, value } }
      } finally {
        input.contentKey.fill(0)
      }
    }
    return processMeetingSpeechRequest(raw)
  } catch {
    return failure('CODEC_FAILURE')
  }
}

const workerPort = parentPort
if (workerPort) {
  workerPort.on('message', (request: unknown) => {
    const startedAt = performance.now()
    const reply = processMeetingSpeechRequest(request)
    const operation =
      request && typeof request === 'object' && 'operation' in request
        ? (request as { operation?: unknown }).operation
        : undefined
    if (request && typeof request === 'object' && 'input' in request) {
      const raw = request as { operation?: unknown; input?: unknown }
      if (raw.input && typeof raw.input === 'object') {
        const input = raw.input as Record<string, unknown>
        const wipeKeys =
          raw.operation === 'encrypt-v2'
            ? ['contentKey', 'iv']
            : raw.operation === 'canonical-record'
              ? ['recordJson']
              : ['contentKey']
        for (const key of wipeKeys) {
          const secret = input[key]
          if (secret instanceof Uint8Array) secret.fill(0)
        }
      }
    }
    if (reply) {
      const measured = { ...reply, workerDurationMs: Math.max(0, performance.now() - startedAt) }
      const value = reply.result.ok ? reply.result.value : undefined
      if (value instanceof Uint8Array) workerPort.postMessage(measured, [value.buffer as ArrayBuffer])
      else if (
        operation === 'canonical-record' &&
        value &&
        typeof value === 'object' &&
        'canonicalBytes' in value &&
        value.canonicalBytes instanceof Uint8Array
      )
        workerPort.postMessage(measured, [value.canonicalBytes.buffer as ArrayBuffer])
      else workerPort.postMessage(measured)
    }
  })
}
