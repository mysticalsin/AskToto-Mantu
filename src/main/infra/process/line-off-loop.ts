import { Buffer } from 'node:buffer'
import { setImmediate } from 'node:timers'
import { Worker } from 'node:worker_threads'

/**
 * structuredClone and JSON.stringify of a transcript line stay off the main thread.
 * postMessage of the line would clone it on the caller, so the main thread only copies
 * plain bytes, a few lines per turn, and the worker runs those two calls.
 * Each element is its own frame: the previous loop cloned each element on its own,
 * so aliases inside one line survive and aliases across lines do not.
 */
export const lineOffLoopBatch = 64
const LINES_PER_TURN = 8

const codec = `const HOLE = Object.freeze(Object.create(null))
function unsupported() { throw new Error('Line codec worker cannot carry this value') }
function bad() { throw new Error('bad line codec frame') }
function pack(value) {
  let buf = Buffer.allocUnsafe(256)
  let offset = 0
  const seen = new Map()
  let next = 0
  const need = (n) => {
    if (offset + n <= buf.length) return
    let size = buf.length
    while (offset + n > size) size <<= 1
    const grown = Buffer.allocUnsafe(size)
    buf.copy(grown, 0, 0, offset)
    buf = grown
  }
  const u8 = (n) => { need(1); buf[offset++] = n }
  const u32 = (n) => { need(4); buf.writeUInt32LE(n, offset); offset += 4 }
  const str = (s) => {
    const raw = Buffer.from(s, 'utf16le')
    u32(s.length)
    need(raw.length)
    raw.copy(buf, offset)
    offset += raw.length
  }
  const walk = (item) => {
    if (item === null) return u8(0)
    if (item === undefined) return u8(1)
    if (item === true) return u8(2)
    if (item === false) return u8(3)
    if (typeof item === 'number') { u8(4); need(8); buf.writeDoubleLE(item, offset); offset += 8; return }
    if (typeof item === 'string') { u8(5); str(item); return }
    if (typeof item !== 'object') unsupported()
    const prior = seen.get(item)
    if (prior !== undefined) { u8(8); u32(prior); return }
    const id = next++
    seen.set(item, id)
    if (Array.isArray(item)) {
      u8(6)
      u32(item.length)
      for (let index = 0; index < item.length; index++) {
        if (!Object.prototype.hasOwnProperty.call(item, index)) u8(9)
        else walk(item[index])
      }
      return
    }
    const proto = Object.getPrototypeOf(item)
    if (proto !== Object.prototype && proto !== null) unsupported()
    const keys = Object.keys(item)
    u8(7)
    u32(keys.length)
    for (const key of keys) { str(key); walk(item[key]) }
  }
  walk(value)
  return buf.subarray(0, offset)
}
function unpack(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  let offset = 0
  const objects = []
  const u8 = () => {
    if (offset >= bytes.length) bad()
    return bytes[offset++]
  }
  const u32 = () => {
    if (offset + 4 > bytes.length) bad()
    const n = bytes.readUInt32LE(offset)
    offset += 4
    return n
  }
  const str = () => {
    const n = u32()
    const end = offset + n * 2
    if (end > bytes.length) bad()
    const text = bytes.toString('utf16le', offset, end)
    offset = end
    return text
  }
  const walk = () => {
    const tag = u8()
    if (tag === 0) return null
    if (tag === 1) return undefined
    if (tag === 2) return true
    if (tag === 3) return false
    if (tag === 4) {
      if (offset + 8 > bytes.length) bad()
      const n = bytes.readDoubleLE(offset)
      offset += 8
      return n
    }
    if (tag === 5) return str()
    if (tag === 8) return objects[u32()]
    if (tag === 9) return HOLE
    if (tag === 6) {
      const list = []
      objects.push(list)
      const count = u32()
      for (let index = 0; index < count; index++) {
        const child = walk()
        if (child === HOLE) list.length += 1
        else list.push(child)
      }
      return list
    }
    if (tag === 7) {
      const record = {}
      objects.push(record)
      const count = u32()
      for (let index = 0; index < count; index++) record[str()] = walk()
      return record
    }
    bad()
  }
  const value = walk()
  if (offset !== bytes.length) bad()
  return value
}
function frameHeader(count) {
  const head = Buffer.allocUnsafe(4)
  head.writeUInt32LE(count)
  return head
}
function framePiece(value) {
  const body = pack(value)
  const out = Buffer.allocUnsafe(4 + body.length)
  out.writeUInt32LE(body.length)
  body.copy(out, 4)
  return out
}
function readCount(bytes) {
  if (bytes.length < 4) bad()
  return bytes.readUInt32LE(0)
}
function readFrame(bytes, offset) {
  if (offset + 4 > bytes.length) bad()
  const size = bytes.readUInt32LE(offset)
  const start = offset + 4
  const end = start + size
  if (end > bytes.length) bad()
  return { value: unpack(bytes.subarray(start, end)), offset: end }
}
function unpackFrames(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const count = readCount(bytes)
  const out = []
  let offset = 4
  for (let index = 0; index < count; index++) {
    const read = readFrame(bytes, offset)
    offset = read.offset
    out.push(read.value)
  }
  if (offset !== bytes.length) bad()
  return out
}
function packFrames(values) {
  const parts = [frameHeader(values.length)]
  for (let index = 0; index < values.length; index++) parts.push(framePiece(values[index]))
  return Buffer.concat(parts)
}
function safeJson(value) {
  const json = JSON.stringify(value)
  if (typeof json !== 'string') unsupported()
  return json.replaceAll('<', ${JSON.stringify('\\u003c')}).replaceAll('>', ${JSON.stringify('\\u003e')})
}
`

const local = new Function(
  'Buffer',
  `${codec}\nreturn { frameHeader, framePiece, readCount, readFrame }`
)(Buffer) as {
  frameHeader: (count: number) => Buffer
  framePiece: (value: unknown) => Buffer
  readCount: (bytes: Buffer) => number
  readFrame: (bytes: Buffer, offset: number) => { value: unknown; offset: number }
}

const WORKER_SOURCE = `'use strict'
const { parentPort } = process.getBuiltinModule('node:worker_threads')
const { Buffer } = process.getBuiltinModule('node:buffer')
${codec}
parentPort.on('message', (msg) => {
  try {
    const input = unpackFrames(Buffer.from(msg.buf))
    const output = msg.op === 'json' ? input.map((value) => safeJson(value)) : input.map((value) => structuredClone(value))
    const packed = packFrames(output)
    const ab = new ArrayBuffer(packed.length)
    Buffer.from(ab).set(packed)
    parentPort.postMessage({ id: msg.id, ok: true, buf: ab }, [ab])
  } catch (error) {
    parentPort.postMessage({ id: msg.id, ok: false, error: error && error.message ? error.message : String(error) })
  }
})
`

interface WorkerReply {
  id: number
  ok: boolean
  buf?: ArrayBuffer
  error?: string
}

let worker: Worker | undefined
let chain: Promise<void> = Promise.resolve()
let nextId = 0
let pendingReject: ((error: Error) => void) | undefined

function yieldTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

function dropWorker(current: Worker): void {
  if (worker === current) worker = undefined
}

function ensureWorker(): Worker {
  if (worker) return worker
  const current = new Worker(WORKER_SOURCE, { eval: true })
  current.unref()
  const fail = (error: Error): void => {
    dropWorker(current)
    const reject = pendingReject
    pendingReject = undefined
    reject?.(error)
  }
  current.on('error', fail)
  current.on('exit', (code) => {
    if (code !== 0) fail(new Error('line codec worker exited'))
    else dropWorker(current)
  })
  worker = current
  return current
}

async function packArray(values: readonly unknown[]): Promise<Buffer> {
  const pieces: Buffer[] = [local.frameHeader(values.length)]
  for (let index = 0; index < values.length; index++) {
    pieces.push(local.framePiece(values[index]))
    if ((index & (LINES_PER_TURN - 1)) === LINES_PER_TURN - 1) await yieldTurn()
  }
  let bytes = 0
  for (const piece of pieces) bytes += piece.length
  const out = Buffer.allocUnsafe(bytes)
  let offset = 0
  for (let index = 0; index < pieces.length; index++) {
    pieces[index].copy(out, offset)
    offset += pieces[index].length
    if ((index & 15) === 15) await yieldTurn()
  }
  return out
}

async function ownedArrayBuffer(packed: Buffer): Promise<ArrayBuffer> {
  const ab = new ArrayBuffer(packed.length)
  const target = Buffer.from(ab)
  const step = 32 * 1024
  for (let offset = 0; offset < packed.length; offset += step) {
    target.set(packed.subarray(offset, Math.min(packed.length, offset + step)), offset)
    if (offset + step < packed.length) await yieldTurn()
  }
  return ab
}

async function unpackArray(buffer: ArrayBuffer, expected: number): Promise<unknown[]> {
  const bytes = Buffer.from(buffer)
  const count = local.readCount(bytes)
  if (count !== expected) throw new Error('line codec worker returned the wrong batch')
  const out: unknown[] = []
  let offset = 4
  for (let index = 0; index < count; index++) {
    const read = local.readFrame(bytes, offset)
    offset = read.offset
    out.push(read.value)
    if ((index & (LINES_PER_TURN - 1)) === LINES_PER_TURN - 1) await yieldTurn()
  }
  if (offset !== bytes.length) throw new Error('bad line codec frame')
  return out
}

function enqueue(op: 'json' | 'clone', ab: ArrayBuffer, id: number): Promise<ArrayBuffer> {
  const run = chain.then(
    () =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        const current = ensureWorker()
        let settled = false
        let onFail: (error: Error) => void = () => undefined
        const finish = (error?: Error, value?: ArrayBuffer): void => {
          if (settled) return
          settled = true
          current.off('message', onMessage)
          if (pendingReject === onFail) pendingReject = undefined
          if (error) reject(error)
          else resolve(value as ArrayBuffer)
        }
        onFail = (error) => finish(error)
        pendingReject = onFail
        const onMessage = (msg: WorkerReply): void => {
          if (!msg || msg.id !== id) return
          if (!msg.ok || !msg.buf) finish(new Error(msg.error || 'line codec worker failed'))
          else finish(undefined, msg.buf)
        }
        current.on('message', onMessage)
        try {
          current.postMessage({ id, op, buf: ab }, [ab])
        } catch (error) {
          finish(error instanceof Error ? error : new Error('line codec worker failed'))
        }
      })
  )
  chain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

async function callBatch(op: 'json' | 'clone', values: readonly unknown[]): Promise<unknown[]> {
  const id = ++nextId
  const packed = await packArray(values)
  const ab = await ownedArrayBuffer(packed)
  const returned = await enqueue(op, ab, id)
  return unpackArray(returned, values.length)
}

async function inBatches(op: 'json' | 'clone', values: readonly unknown[]): Promise<unknown[]> {
  if (values.length === 0) return []
  const out: unknown[] = []
  for (let index = 0; index < values.length; index += lineOffLoopBatch) {
    const part = await callBatch(op, values.slice(index, index + lineOffLoopBatch))
    for (const item of part) out.push(item)
    if (index + lineOffLoopBatch < values.length) await yieldTurn()
  }
  return out
}

/** Same characters as JSON.stringify(line).replaceAll('<','\\u003c').replaceAll('>','\\u003e'), computed off the main thread. */
export function safeJsonValuesOffLoop(values: readonly unknown[]): Promise<string[]> {
  return inBatches('json', values) as Promise<string[]>
}

/** Same as mapping structuredClone over each element, with those clones off the main thread. */
export function structuredCloneValuesOffLoop(values: readonly unknown[]): Promise<unknown[]> {
  return inBatches('clone', values)
}

/** Start the thread and compile both operations before a measured event-loop window. */
export function warmLineOffLoop(): Promise<void> {
  ensureWorker()
  const sample = [{ warm: true, text: 'bonjour' }]
  return safeJsonValuesOffLoop(sample).then(() => structuredCloneValuesOffLoop(sample).then(() => undefined))
}
