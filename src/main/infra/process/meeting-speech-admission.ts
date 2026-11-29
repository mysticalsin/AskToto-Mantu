import { setImmediate } from 'node:timers'
import type { SpeechProvenanceLimits } from '@shared/meeting-speech-contract'
import { flatPieces } from '../storage/utf8-off-loop'
import type { MeetingSpeechOperation } from './meeting-speech-protocol'

/** Characters measured, copied or joined before the event loop gets another turn. */
const CHUNK = 8_192

function yieldNow(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function sliceEnd(text: string, start: number): number {
  let end = Math.min(text.length, start + CHUNK)
  if (end < text.length && end > start) {
    const tail = text.charCodeAt(end - 1)
    if (tail >= 0xd800 && tail <= 0xdbff) end--
  }
  if (end <= start) end = Math.min(text.length, start + CHUNK)
  return end
}

async function joinParts(parts: string[]): Promise<string> {
  let groups = parts
  while (groups.length > 1) {
    const next: string[] = []
    for (let index = 0; index < groups.length; index += 8) {
      next.push(groups.slice(index, index + 8).join(''))
      await yieldNow()
    }
    groups = next
  }
  return groups[0] ?? ''
}

async function cloneString(text: string): Promise<string> {
  // A remembered rope shares its immutable pieces. Slicing it would flatten every byte in one turn.
  if (flatPieces(text) || text.length <= CHUNK) return text
  if (process.env.METIS_LOOP_DEBUG === '1') console.log('clone-slice', text.length)
  const parts: string[] = []
  for (let index = 0; index < text.length; ) {
    const end = sliceEnd(text, index)
    parts.push(text.slice(index, end))
    index = end
    await yieldNow()
  }
  return joinParts(parts)
}

class PieceByteCursor {
  constructor(
    readonly pieces: readonly string[],
    readonly index: number
  ) {}
}

/** A long array is expanded a few records at a time. Pushing every record in one step blocks the loop. */
class ArrayCursor {
  constructor(
    readonly items: readonly unknown[],
    readonly index: number,
    readonly itemDepth: number
  ) {}
}

interface EstimateState {
  stack: Array<{ value: unknown; depth: number }>
  seen: Set<object>
  derivedNodeLimit: number
  limit: number
  size: number
  nodes: number
  stopped: boolean
}

function createEstimate(root: unknown, limit: number, limits: SpeechProvenanceLimits): EstimateState {
  return {
    stack: [{ value: root, depth: 0 }],
    seen: new Set<object>(),
    derivedNodeLimit: Math.min(Number.MAX_SAFE_INTEGER, 64 + limits.maxRecords * 64 + limits.maxWords * 16),
    limit,
    size: 0,
    nodes: 0,
    stopped: false
  }
}

function stopEstimate(state: EstimateState, size: number): void {
  state.size = size
  state.stopped = true
  state.stack.length = 0
}

/** One shared walk. `maxSteps` lets a long meeting return to the event loop between slices. */
function estimateSteps(state: EstimateState, maxSteps: number): void {
  let steps = 0
  const debug = process.env.METIS_LOOP_DEBUG === '1'
  while (state.stack.length && steps < maxSteps && !state.stopped) {
    steps++
    const started = debug ? performance.now() : 0
    const { value, depth } = state.stack.pop()!
    if (++state.nodes > state.derivedNodeLimit || depth > 16) {
      stopEstimate(state, state.limit + 1)
      return
    }
    if (typeof value === 'string') {
      const pieces = value.length > CHUNK ? flatPieces(value) : undefined
      if (pieces) {
        // Byte length of the flat pieces. Slicing the rope would flatten the whole meeting.
        state.stack.push({ value: new PieceByteCursor(pieces, 0), depth })
        state.nodes--
      } else if (value.length > CHUNK) {
        const end = sliceEnd(value, 0)
        state.stack.push({ value: value.slice(end), depth })
        // The remainder is the same string, not another JSON node.
        state.nodes--
        state.size += Buffer.byteLength(value.slice(0, end), 'utf8')
      } else state.size += Buffer.byteLength(value, 'utf8') + 2
    } else if (value instanceof PieceByteCursor) {
      const end = Math.min(value.pieces.length, value.index + 32)
      for (let index = value.index; index < end; index++) state.size += Buffer.byteLength(value.pieces[index], 'utf8')
      if (end < value.pieces.length) state.stack.push({ value: new PieceByteCursor(value.pieces, end), depth })
      state.nodes--
    } else if (typeof value === 'number') state.size += Number.isFinite(value) ? String(value).length : state.limit + 1
    else if (typeof value === 'boolean') state.size += value ? 4 : 5
    else if (value === null) state.size += 4
    else if (value === undefined) continue
    else if (value instanceof Uint8Array) state.size += value.byteLength
    else if (Array.isArray(value)) {
      if (state.seen.has(value)) {
        stopEstimate(state, state.limit + 1)
        return
      }
      state.seen.add(value)
      // Reject before expanding a hostile array onto the traversal stack. The array is already
      // caller-owned; duplicating a huge element list here would itself block the main thread.
      if (
        value.length > state.derivedNodeLimit - state.nodes - state.stack.length ||
        state.size + 2 + value.length > state.limit
      ) {
        stopEstimate(state, state.limit + 1)
        return
      }
      state.size += 2 + value.length
      state.stack.push({ value: new ArrayCursor(value, 0, depth + 1), depth })
    } else if (value instanceof ArrayCursor) {
      const end = Math.min(value.items.length, value.index + 32)
      for (let index = value.index; index < end; index++) {
        state.stack.push({ value: value.items[index], depth: value.itemDepth })
      }
      if (end < value.items.length) state.stack.push({ value: new ArrayCursor(value.items, end, value.itemDepth), depth })
      state.nodes--
    } else if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      if (state.seen.has(value)) {
        stopEstimate(state, state.limit + 1)
        return
      }
      state.seen.add(value)
      state.size += 2
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue
        state.size += Buffer.byteLength(key, 'utf8') + 3
        if (state.size > state.limit) {
          stopEstimate(state, state.size)
          return
        }
        if (state.nodes + state.stack.length >= state.derivedNodeLimit) {
          stopEstimate(state, state.limit + 1)
          return
        }
        state.stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 })
      }
    } else {
      stopEstimate(state, state.limit + 1)
      return
    }
    if (state.size > state.limit) {
      stopEstimate(state, state.size)
      return
    }
    if (debug) {
      const elapsed = performance.now() - started
      if (elapsed > 5) {
        const kind =
          value instanceof PieceByteCursor
            ? 'pieces'
            : value instanceof ArrayCursor
              ? 'array'
              : Array.isArray(value)
                ? 'list'
                : typeof value
        const size =
          typeof value === 'string'
            ? value.length
            : Array.isArray(value)
              ? value.length
              : value instanceof PieceByteCursor
                ? value.pieces.length
                : value instanceof ArrayCursor
                  ? value.items.length
                  : 0
        console.log('estimate-step', elapsed.toFixed(1), kind, size)
      }
    }
  }
}

/** Estimate JSON-compatible input size without constructing a second full JSON string on main. */
export function estimatedBytes(root: unknown, limit: number, limits: SpeechProvenanceLimits): number {
  const state = createEstimate(root, limit, limits)
  estimateSteps(state, Number.POSITIVE_INFINITY)
  return state.size
}

export async function estimatedBytesOffLoop(
  root: unknown,
  limit: number,
  limits: SpeechProvenanceLimits
): Promise<number> {
  const state = createEstimate(root, limit, limits)
  while (state.stack.length && !state.stopped) {
    estimateSteps(state, 4)
    if (state.stack.length && !state.stopped) await yieldNow()
  }
  return state.size
}

export function admissionYields(operation: MeetingSpeechOperation, input: unknown): boolean {
  if (operation === 'render') return Array.isArray(input) && input.length > 24
  if (operation === 'rewrite') {
    const lines = input && typeof input === 'object' ? (input as { lines?: unknown }).lines : undefined
    return Array.isArray(lines) && lines.length > 24
  }
  if ((operation === 'decode' || operation === 'project') && typeof input === 'string') return input.length > CHUNK
  if (operation === 'encrypt-v2' && input && typeof input === 'object') {
    const content = (input as { content?: unknown }).content
    return typeof content === 'string' && content.length > CHUNK
  }
  if (operation === 'decrypt-v2' && input && typeof input === 'object') {
    const envelope = (input as { envelopeJson?: unknown }).envelopeJson
    return envelope instanceof Uint8Array && envelope.byteLength > CHUNK
  }
  return false
}

async function cloneBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength <= CHUNK) return bytes.slice()
  const merged = new Uint8Array(bytes.byteLength)
  for (let index = 0; index < bytes.byteLength; index += CHUNK) {
    merged.set(bytes.subarray(index, index + CHUNK), index)
    await yieldNow()
  }
  return merged
}

export async function cloneOffLoop(input: unknown): Promise<unknown> {
  if (typeof input === 'string') return cloneString(input)
  if (Array.isArray(input)) {
    const out: unknown[] = []
    for (let index = 0; index < input.length; index += 8) {
      for (const item of structuredClone(input.slice(index, index + 8))) out.push(item)
      await yieldNow()
    }
    return out
  }
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>
    if (typeof record.content === 'string' && record.content.length > CHUNK) {
      const content = await cloneString(record.content)
      const rest: Record<string, unknown> = {}
      for (const key of Object.keys(record)) {
        if (key === 'content') continue
        rest[key] = record[key]
      }
      const cloned = structuredClone(rest) as Record<string, unknown>
      cloned.content = content
      return cloned
    }
    if (record.envelopeJson instanceof Uint8Array && record.envelopeJson.byteLength > CHUNK) {
      const envelopeJson = await cloneBytes(record.envelopeJson)
      const rest: Record<string, unknown> = {}
      for (const key of Object.keys(record)) {
        if (key === 'envelopeJson') continue
        rest[key] = record[key]
      }
      const cloned = structuredClone(rest) as Record<string, unknown>
      cloned.envelopeJson = envelopeJson
      return cloned
    }
    if (Array.isArray(record.lines) && record.lines.length > 24) {
      const lines = await cloneOffLoop(record.lines)
      const rest: Record<string, unknown> = {}
      for (const key of Object.keys(record)) {
        if (key === 'lines' || key === 'text') continue
        rest[key] = record[key]
      }
      const cloned = structuredClone(rest) as Record<string, unknown>
      if (typeof record.text === 'string' && record.text.length > CHUNK) cloned.text = await cloneString(record.text)
      else if (typeof record.text === 'string') cloned.text = record.text
      else if (record.text !== undefined) cloned.text = structuredClone(record.text)
      cloned.lines = lines
      return cloned
    }
  }
  return structuredClone(input)
}
