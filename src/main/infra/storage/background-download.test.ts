import { describe, expect, it, vi } from 'vitest'
import { readClassed, readDownloading, readForAnswer } from './background-download'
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

describe('a file that an answer is waiting for', () => {
  it.each([
    ['ok', undefined],
    ['dataless', true],
    ['unknown', true]
  ] as const)('gives the bytes of a file of class %s', async (status, hydrate) => {
    const read = vi.fn<StorageGateway['read']>(async () => bytes)
    expect(await readForAnswer(gatewayReading(read), 'a', status)).toEqual(bytes)
    expect(read.mock.calls.map(([, options]) => options?.hydrate)).toEqual([hydrate])
  })

  it('does not wait for the end of a slow download, which goes on', async () => {
    const running = gate()
    const read = vi.fn<StorageGateway['read']>(async () => {
      await running.done
      return bytes
    })
    const gateway = gatewayReading(read)
    expect(await readForAnswer(gateway, 'a', 'dataless')).toEqual({ status: 'timeout' })
    running.open()
    expect(await readDownloading(gateway, 'b')).toEqual(bytes)
    expect(read.mock.calls.map(([rel]) => rel)).toEqual(['a', 'b'])
  }, 20_000)
})

// Windows also refuses a file that is just being replaced, so one refusal is not believed.
describe('a background read that is refused', () => {
  const refused: ReadResult = { status: 'unavailable', code: 'EPERM' }
  const answering = (...answers: ReadResult[]) => vi.fn<StorageGateway['read']>(async () => answers.shift() ?? bytes)

  it.each([
    ['ok', undefined],
    ['dataless', true]
  ] as const)('gives the bytes of a file of class %s that is readable at the second look', async (status, hydrate) => {
    const read = answering(refused)
    expect(await readClassed(gatewayReading(read), 'a', status)).toEqual(bytes)
    // Only a cloud-only file is downloaded. That asks the disk each time; a plain second look has to say so.
    expect(read.mock.calls.map(([, options]) => options?.hydrate)).toEqual([hydrate, hydrate])
    expect(read.mock.calls[1]?.[1]).toMatchObject(hydrate ? { hydrate } : { again: true })
  })

  it('stays refused when the second look is refused too, and is not asked a third time', async () => {
    const read = answering(refused, refused)
    expect(await readClassed(gatewayReading(read), 'a', 'ok')).toEqual(refused)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not ask a silent disk again', async () => {
    const silent: ReadResult = { status: 'unavailable', code: 'EIO' }
    const read = answering(silent)
    expect(await readClassed(gatewayReading(read), 'a', 'ok')).toEqual(silent)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
