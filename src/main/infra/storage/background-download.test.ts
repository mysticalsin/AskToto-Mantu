import { describe, expect, it, vi } from 'vitest'
import { readDownloading } from './background-download'
import type { ReadOptions, ReadResult, StorageGateway } from './gateway'

const bytes: ReadResult = { status: 'ok', version: { mtimeMs: 1, ctimeMs: 1, size: 1 }, bytes: Buffer.from('x') }

/** A gateway of which only `read` is used here. */
const gatewayReading = (read: (rel: string, options?: ReadOptions) => Promise<ReadResult>): StorageGateway => ({
  read,
  list: async () => ({ status: 'missing' }),
  classify: async () => new Map(),
  stream: async () => {
    throw new Error('not used')
  }
})

const gate = (): { done: Promise<void>; open: () => void } => {
  let open = (): void => {}
  const done = new Promise<void>((resolve) => (open = resolve))
  return { done, open }
}

/** Lets everything that can run without the disk run. */
const idle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('background downloads of cloud-only files', () => {
  it('downloads one file at a time, even when several are asked for together', async () => {
    const order: string[] = []
    const first = gate()
    const gateway = gatewayReading(async (rel) => {
      order.push(`begin ${rel}`)
      if (rel === 'a') await first.done
      order.push(`end ${rel}`)
      return bytes
    })
    const both = Promise.all([readDownloading(gateway, 'a'), readDownloading(gateway, 'b')])
    await idle()
    expect(order).toEqual(['begin a'])
    first.open()
    expect(await both).toEqual([bytes, bytes])
    expect(order).toEqual(['begin a', 'end a', 'begin b', 'end b'])
  })

  it('starts nothing new while a download that was given up on is still running', async () => {
    const running = gate()
    const read = vi.fn(async (rel: string, options?: ReadOptions): Promise<ReadResult> => {
      if (rel !== 'a') return bytes
      options?.onProgress?.({ state: 'failed', status: 'timeout', settled: running.done })
      return { status: 'timeout' }
    })
    const gateway = gatewayReading(read)
    expect(await readDownloading(gateway, 'a')).toEqual({ status: 'timeout' })
    expect(await readDownloading(gateway, 'b')).toEqual({ status: 'timeout' })
    expect(read).toHaveBeenCalledTimes(1)
    // It ends at last, which also leaves the module at rest for other tests.
    running.open()
    await idle()
    expect(await readDownloading(gateway, 'b')).toEqual(bytes)
  })
})
