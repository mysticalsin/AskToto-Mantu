import { Buffer } from 'node:buffer'
import { Worker } from 'node:worker_threads'

/**
 * structuredClone and JSON.stringify of a transcript line were single main-thread turns
 * (Windows c3316 50ms, Ubuntu j4096 21ms). postMessage of the line would clone it on the
 * caller, so the main thread only copies plain bytes and the worker runs those two calls.
 * A batch is at most four lines. Cross-line object identity was already not preserved:
 * the previous loop cloned each element on its own.
 */
const BATCH = 4

const codec = `const HOLE = Object.freeze(Object.create(null))
function unsupported() { throw new Error('Line codec worker cannot carry this value') }
function pack(value) {
  const chunks = []
  const seen = new Map()
  let next = 0
  const u8 = (n) => { const b = Buffer.allocUnsafe(1); b[0] = n; chunks.push(b) }
  const u32 = (n) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n); chunks.push(b) }
  const str = (s) => { u32(s.length); chunks.push(Buffer.from(s, 'utf16le')) }
  const walk = (item) => {
    if (item === null) return u8(0)
    if (item === undefined) return u8(1)
    if (item === true) return u8(2)
    if (item === false) return u8(3)
    if (typeof item === 'number') {
      u8(4)
      const b = Buffer.allocUnsafe(8)
      b.writeDoubleLE(item)
      chunks.push(b)
      return
    }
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
  return Buffer.concat(chunks)
}
function unpack(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  let offset = 0
  const objects = []
  const u8 = () => {
    if (offset >= bytes.length) throw new Error('bad line codec frame')
    return bytes[offset++]
  }
  const u32 = () => { const n = bytes.readUInt32LE(offset); offset += 4; return n }
  const str = () => {
    const n = u32()
    const end = offset + n * 2
    if (end > bytes.length) throw new Error('bad line codec frame')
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
      if (offset + 8 > bytes.length) throw new Error('bad line codec frame')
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
    throw new Error('bad line codec frame')
  }
  const value = walk()
  if (offset !== bytes.length) throw new Error('bad line codec frame')
  return value
}
function safeJson(value) {
  const json = JSON.stringify(value)
  if (typeof json !== 'string') throw new Error('Line codec worker cannot encode this value')
  return json.replaceAll('<', ${JSON.stringify('\\u003c')}).replaceAll('>', ${JSON.stringify('\\u003e')})
}
`

const local = new Function('Buffer', `${codec}\nreturn { pack, unpack }`)(Buffer) as {
  pack: (value: unknown) => Buffer
  unpack: (buf: Buffer) => unknown
}

const WORKER_SOURCE = `'use strict'
const { parentPort } = process.getBuiltinModule('node:worker_threads')
const { Buffer } = process.getBuiltinModule('node:buffer')
${codec}
parentPort.on('message', (msg) => {
  try {
    const input = unpack(Buffer.from(msg.buf))
    if (!Array.isArray(input)) throw new Error('Line codec worker expected a batch')
    const output = msg.op === 'json' ? input.map((value) => safeJson(value)) : input.map((value) => structuredClone(value))
    const packed = pack(output)
    const ab = new ArrayBuffer(packed.byteLength)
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

function callBatch(op: 'json' | 'clone', values: readonly unknown[]): Promise<unknown[]> {
  const id = ++nextId
  const packed = local.pack(values)
  const ab = new ArrayBuffer(packed.byteLength)
  Buffer.from(ab).set(packed)
  const run = chain.then(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const current = ensureWorker()
        let settled = false
        let onFail: (error: Error) => void = () => undefined
        const finish = (error?: Error, value?: unknown[]): void => {
          if (settled) return
          settled = true
          current.off('message', onMessage)
          if (pendingReject === onFail) pendingReject = undefined
          if (error) reject(error)
          else resolve(value ?? [])
        }
        onFail = (error) => finish(error)
        pendingReject = onFail
        const onMessage = (msg: WorkerReply): void => {
          if (!msg || msg.id !== id) return
          if (!msg.ok || !msg.buf) {
            finish(new Error(msg.error || 'line codec worker failed'))
            return
          }
          try {
            const out = local.unpack(Buffer.from(msg.buf))
            if (!Array.isArray(out) || out.length !== values.length) finish(new Error('line codec worker returned the wrong batch'))
            else finish(undefined, out)
          } catch (error) {
            finish(error instanceof Error ? error : new Error('line codec worker failed'))
          }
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

async function inBatches(op: 'json' | 'clone', values: readonly unknown[]): Promise<unknown[]> {
  const out: unknown[] = []
  for (let index = 0; index < values.length; index += BATCH) {
    const part = await callBatch(op, values.slice(index, index + BATCH))
    for (const item of part) out.push(item)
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
