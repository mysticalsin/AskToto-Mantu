import { describe, expect, it, vi } from 'vitest'
import { fetchForAnswer, readClassed, readDownloading } from './background-download'
import type { ReadOptions, ReadResult, StorageGateway } from './gateway'

const version = { mtimeMs: 1, ctimeMs: 1, size: 1 }
const bytes: ReadResult = { status: 'ok', version, bytes: Buffer.from('x') }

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
  /** The first file takes until the gate opens. */
  const slowFirst = (running: { done: Promise<void> }) =>
    vi.fn<StorageGateway['read']>(async (rel) => {
      if (rel === 'a') await running.done
      return bytes
    })

  it('is fetched once for all who wait, and anew when it has changed', async () => {
    const running = gate()
    const read = slowFirst(running)
    const gateway = gatewayReading(read)
    const use = vi.fn((got: ReadResult) => got.status)
    const waiting = Promise.all([1, 2, 3].map(() => fetchForAnswer(gateway, 'a', version, use)))
    const changed = fetchForAnswer(gateway, 'a', { ...version, mtimeMs: 2 }, () => 'the new one')
    running.open()
    expect(await waiting).toEqual(['ok', 'ok', 'ok'])
    expect(await changed).toBe('the new one')
    expect(use).toHaveBeenCalledTimes(1)
    expect(read.mock.calls.map(([rel, options]) => [rel, options?.hydrate])).toEqual([
      ['a', true],
      ['a', true]
    ])
  })

  it('is used also when it arrives after they went on', async () => {
    const running = gate()
    const gateway = gatewayReading(slowFirst(running))
    const use = vi.fn(() => 'used')
    expect(await fetchForAnswer(gateway, 'a', version, use)).toBeNull()
    expect(await fetchForAnswer(gateway, 'a', version, use)).toBeNull() // the same fetch, so the moment is over
    expect(use).not.toHaveBeenCalled()
    running.open()
    await vi.waitFor(() => expect(use).toHaveBeenCalledTimes(1))
    expect(await fetchForAnswer(gateway, 'a', version, use)).toBe('used')
  }, 20_000)

  it('goes ahead of every download that has not begun', async () => {
    const running = gate()
    const read = slowFirst(running)
    const gateway = gatewayReading(read)
    const behind = Promise.all([readDownloading(gateway, 'a'), readDownloading(gateway, 'b')])
    const answer = fetchForAnswer(gateway, 'c', version, () => 'used')
    running.open()
    expect(await answer).toBe('used')
    await behind
    expect(read.mock.calls.map(([rel]) => rel)).toEqual(['a', 'c', 'b'])
  })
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

  it.each(['ok', 'dataless'] as const)('is given no more bytes than asked for, class %s', async (status) => {
    const read = answering()
    await readClassed(gatewayReading(read), 'a', status, { maxBytes: 10 })
    expect(read.mock.calls[0]?.[1]).toMatchObject({ maxBytes: 10 })
  })

  it('does not ask a silent disk again', async () => {
    const silent: ReadResult = { status: 'unavailable', code: 'EIO' }
    const read = answering(silent)
    expect(await readClassed(gatewayReading(read), 'a', 'ok')).toEqual(silent)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
