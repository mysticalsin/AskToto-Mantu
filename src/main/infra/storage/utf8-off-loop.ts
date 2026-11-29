import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setImmediate } from 'node:timers'

/** Bytes decoded or encoded before the event loop gets another turn. */
const CHUNK = 8_192

function yieldNow(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

export async function traceLoop<T>(label: string, body: () => Promise<T>): Promise<T> {
  if (process.env.METIS_LOOP_DEBUG !== '1') return body()
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  try {
    return await body()
  } finally {
    delay.disable()
    console.log('loop', label, (delay.max / 1e6).toFixed(1))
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

export async function joinTextOffLoop(parts: string[]): Promise<string> {
  let groups = parts
  while (groups.length > 1) {
    const next: string[] = []
    for (let index = 0; index < groups.length; index += 2) {
      next.push(index + 1 < groups.length ? groups[index] + groups[index + 1] : groups[index])
      await yieldNow()
    }
    groups = next
  }
  return groups[0] ?? ''
}

/** Same bytes as `Buffer.from(content, 'utf8')`. A long meeting returns between slices. */
export async function utf8Buffer(content: string): Promise<Buffer> {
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
