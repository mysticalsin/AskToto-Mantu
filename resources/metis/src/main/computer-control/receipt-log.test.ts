import { describe, expect, it } from 'vitest'
import { createComputerReceiptLog, type ComputerReceiptIo } from './receipt-log'

const PID_A = 'a'.repeat(24)
const PID_B = 'b'.repeat(24)
const K1 = '1'.repeat(64)
const K2 = '2'.repeat(64)

function memoryIo(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  const io: ComputerReceiptIo & { failWrites: boolean; failReads: boolean } = {
    failWrites: false,
    failReads: false,
    async read(pid) {
      if (io.failReads) throw new Error('EACCES')
      return files.get(pid) ?? null
    },
    async write(pid, text) {
      if (io.failWrites) throw new Error('ENOSPC')
      files.set(pid, text)
    }
  }
  return { io, files }
}

function logOver(io: ComputerReceiptIo, partition: () => string | null = () => PID_A) {
  let clock = 1_000
  return createComputerReceiptLog({ io, scope: partition, now: () => (clock += 10) })
}

describe('computer receipt log (G39): durable, content-free, owner-partition scoped', () => {
  it('records an act before dispatch and settles it afterwards, with only keys, kinds, outcomes and times', async () => {
    const { io, files } = memoryIo()
    const log = logOver(io)
    expect(await log.begin({ key: K1, action: 'set-value', startedAt: 1, replayOf: null })).toBe('ok')
    expect((await log.entries())[0]).toMatchObject({ key: K1, action: 'set-value', state: 'dispatching' })
    await log.settle(K1, 'verified', 2)
    const [entry] = await log.entries()
    expect(entry).toMatchObject({ state: 'verified', startedAt: 1, endedAt: 2, reconciled: null })
    expect(Object.keys(entry as object).sort()).toEqual(
      ['action', 'endedAt', 'key', 'reconciled', 'replayOf', 'replayedBy', 'startedAt', 'state'].sort()
    )
    expect(files.get(PID_A)).toBeDefined()
  })

  it('refuses a key it already holds, so a replay cannot overwrite the first record', async () => {
    const { io } = memoryIo()
    const log = logOver(io)
    await log.begin({ key: K1, action: 'press', startedAt: 1, replayOf: null })
    await log.settle(K1, 'uncertain', 2)
    expect(await log.begin({ key: K1, action: 'press', startedAt: 3, replayOf: null })).toBe('duplicate')
    expect((await log.entries())[0]?.state).toBe('uncertain')
  })

  it('a dispatch interrupted by a crash of Métis itself reads back as interrupted, never as done', async () => {
    const { io } = memoryIo()
    await logOver(io).begin({ key: K1, action: 'set-value', startedAt: 1, replayOf: null })
    // A new process: nothing is live in memory.
    const reborn = logOver(io)
    expect((await reborn.entries())[0]?.state).toBe('interrupted')
    expect(await reborn.begin({ key: K1, action: 'set-value', startedAt: 5, replayOf: null })).toBe('duplicate')
  })

  it('keeps one file per owner partition and shows none without one', async () => {
    const { io, files } = memoryIo()
    let current: string | null = PID_A
    const log = logOver(io, () => current)
    await log.begin({ key: K1, action: 'focus', startedAt: 1, replayOf: null })
    current = PID_B
    expect(await log.entries()).toEqual([])
    await log.begin({ key: K2, action: 'focus', startedAt: 1, replayOf: null })
    expect([...files.keys()].sort()).toEqual([PID_A, PID_B])
    current = null
    await expect(log.begin({ key: '3'.repeat(64), action: 'focus', startedAt: 1, replayOf: null })).rejects.toThrow()
    expect(await log.entries()).toEqual([])
  })

  it('fails closed when the record cannot be written or read', async () => {
    const { io } = memoryIo()
    const log = logOver(io)
    io.failWrites = true
    await expect(log.begin({ key: K1, action: 'press', startedAt: 1, replayOf: null })).rejects.toThrow()
    io.failWrites = false
    io.failReads = true
    await expect(log.begin({ key: K1, action: 'press', startedAt: 1, replayOf: null })).rejects.toThrow()
  })

  it('treats a corrupt or foreign-shaped file as empty, and the next write replaces it', async () => {
    const { io, files } = memoryIo({ [PID_A]: '{"v":1,"entries":[{"key":"nope","label":"Send"}]}' })
    const log = logOver(io)
    expect(await log.entries()).toEqual([])
    await log.begin({ key: K1, action: 'press', startedAt: 1, replayOf: null })
    expect(files.get(PID_A)).not.toContain('Send')
  })

  it('drops an entry whose act never reached the helper', async () => {
    const { io } = memoryIo()
    const log = logOver(io)
    await log.begin({ key: K1, action: 'press', startedAt: 1, replayOf: null })
    await log.drop(K1)
    expect(await log.entries()).toEqual([])
  })

  it('records the reconcile verdict and the replay link, and is bounded', async () => {
    const { io } = memoryIo()
    const log = logOver(io)
    await log.begin({ key: K1, action: 'set-value', startedAt: 1, replayOf: null })
    await log.settle(K1, 'uncertain', 2)
    await log.reconciled(K1, 'not_applied')
    await log.replayedBy(K1, K2)
    expect((await log.entries())[0]).toMatchObject({ reconciled: 'not_applied', replayedBy: K2 })
    for (let i = 0; i < 260; i += 1) {
      const key = i.toString(16).padStart(64, '0')
      await log.begin({ key, action: 'focus', startedAt: i, replayOf: null })
      await log.settle(key, 'verified', i)
    }
    expect((await log.entries()).length).toBeLessThanOrEqual(200)
  })
})
