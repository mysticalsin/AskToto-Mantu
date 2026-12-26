import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  drainOperatorQueue,
  enqueueOperatorItem,
  enqueuePreEnrolItem,
  loadQueueState,
  OPERATOR_QUEUE_MAX_ITEMS,
  purgeOperatorQueue,
  queueFilePath,
  saveQueueState,
  type QueueSendResult
} from './operator-queue'

function openGate(): { wait: Promise<void>; open: () => void } {
  let opened = false
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = () => {
      if (opened) return
      opened = true
      resolve()
    }
  })
  return { wait, open: finish }
}

describe('operator queue drain races', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'operator-queue-drain-race-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps an item enqueued while send is pending', async () => {
    const now = 5_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'due' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['due']))
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'kept' } }, undefined, now + 10)
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['due', 'kept'])
      gate.open()
      await drain
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['kept'])
    } finally {
      gate.open()
    }
  })

  it('sends a due item that arrives during send exactly once', async () => {
    const now = 6_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'due' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['due']))
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'arrived' } }, { retryAfterMs: 0 }, now + 1)
      gate.open()
      await drain
      expect(started).toEqual(['due', 'arrived'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      gate.open()
    }
  })

  it('does not restore a purge that lands while send is pending, and does not send a later item', async () => {
    const now = 7_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      purgeOperatorQueue(dir)
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'after-purge' } }, undefined, now + 10)
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['after-purge'])
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['after-purge'])
      expect(loadQueueState(dir).droppedSinceReport).toBe(0)
    } finally {
      gate.open()
    }
  })

  it('stops sending and saving once allowed() is false, so a purge stays purged', async () => {
    const now = 8_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    let allowed = true
    const drain = drainOperatorQueue(
      dir,
      now + 10,
      async (_path, body) => {
        started.push(String(body.id))
        await gate.wait
        return { ok: false, status: 503 }
      },
      () => allowed
    )
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      allowed = false
      purgeOperatorQueue(dir)
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir)).toEqual({ items: [], droppedSinceReport: 0 })
    } finally {
      gate.open()
    }
  })

  it('a failed send keeps its backoff, and an item enqueued during that send stays queued', async () => {
    const now = 9_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'flaky' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    let sending = false
    const drain = drainOperatorQueue(dir, now + 50, async () => {
      sending = true
      await gate.wait
      return { ok: false, retryAfterMs: 9_000 }
    })
    try {
      await vi.waitFor(() => expect(sending).toBe(true))
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'kept' } }, undefined, now + 50)
      gate.open()
      const report = await drain
      expect(report.queued).toBe(2)
      const state = loadQueueState(dir)
      const flaky = state.items.find((item) => item.body.id === 'flaky')
      expect(flaky).toMatchObject({ attempts: 1, nextAttemptAt: now + 50 + 9_000 })
      expect(state.items.map((item) => item.body.id)).toEqual(['flaky', 'kept'])
    } finally {
      gate.open()
    }
  })

  it('a thrown sender keeps the item queued with backoff and does not drop a concurrent enqueue', async () => {
    const now = 9_500_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'flaky' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    let sending = false
    const drain = drainOperatorQueue(dir, now + 50, async () => {
      sending = true
      await gate.wait
      throw new Error('ECONNRESET')
    })
    try {
      await vi.waitFor(() => expect(sending).toBe(true))
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'kept' } }, undefined, now + 50)
      gate.open()
      const report = await drain
      expect(report.queued).toBe(2)
      const flaky = loadQueueState(dir).items.find((item) => item.body.id === 'flaky')
      expect(flaky).toMatchObject({ attempts: 1, nextAttemptAt: now + 50 + 5 * 60_000 })
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toContain('kept')
    } finally {
      gate.open()
    }
  })

  it('overlapping drains send each due item once', async () => {
    const now = 10_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const send = async (_path: string, body: Record<string, unknown>): Promise<QueueSendResult> => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    }
    const first = drainOperatorQueue(dir, now + 10, send)
    const second = drainOperatorQueue(dir, now + 10, send)
    try {
      await vi.waitFor(() => expect(started.length).toBeGreaterThan(0))
      await Promise.resolve()
      expect(started).toEqual(['first'])
      gate.open()
      await Promise.all([first, second])
      expect(started).toEqual(['first', 'second'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      gate.open()
      await Promise.allSettled([first, second])
    }
  })

  it('does not send an item queued after a purge, even when that item is already due', async () => {
    const now = 12_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      purgeOperatorQueue(dir)
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'after' } }, { retryAfterMs: 0 }, now + 2)
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['after'])
    } finally {
      gate.open()
    }
  })

  it('does not record the in-flight outcome or send later items when allowed() flips off', async () => {
    const now = 13_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'waiting' } }, undefined, now + 10)
    const gate = openGate()
    const started: string[] = []
    let allowed = true
    const drain = drainOperatorQueue(
      dir,
      now + 10,
      async (_path, body) => {
        started.push(String(body.id))
        await gate.wait
        return { ok: false, retryAfterMs: 4_000 }
      },
      () => allowed
    )
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      allowed = false
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      const state = loadQueueState(dir)
      expect(state.items.map((item) => item.body.id)).toEqual(['first', 'second', 'waiting'])
      expect(state.items[0]).toMatchObject({ attempts: 0, nextAttemptAt: now })
    } finally {
      gate.open()
    }
  })

  it('does not send or rewrite the file when allowed() is already false', async () => {
    const now = 14_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'due' } }, { retryAfterMs: 0 }, now)
    const loaded = loadQueueState(dir)
    saveQueueState(dir, { ...loaded, droppedSinceReport: 4 })
    const snapshot = loadQueueState(dir)
    let sends = 0
    const report = await drainOperatorQueue(
      dir,
      now + 10,
      async () => {
        sends += 1
        return { ok: true }
      },
      () => false
    )
    expect(sends).toBe(0)
    expect(report).toEqual({ queued: 1, dropped: 0 })
    expect(loadQueueState(dir)).toEqual(snapshot)
  })

  it('sends an immediate-retry failure once and keeps that backoff', async () => {
    const now = 15_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'again' } }, { retryAfterMs: 0 }, now)
    let sends = 0
    const report = await drainOperatorQueue(dir, now + 5, async () => {
      sends += 1
      return { ok: false, retryAfterMs: 0 }
    })
    expect(sends).toBe(1)
    expect(report.queued).toBe(1)
    expect(loadQueueState(dir).items[0]).toMatchObject({ attempts: 1, nextAttemptAt: now + 5 })
  })

  it('does not resurrect an in-flight item the cap drops while send is pending', async () => {
    const now = 16_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'oldest' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    let sends = 0
    const drain = drainOperatorQueue(dir, now + 10, async () => {
      sends += 1
      await gate.wait
      return { ok: false, status: 503 }
    })
    try {
      await vi.waitFor(() => expect(sends).toBe(1))
      for (let i = 0; i < OPERATOR_QUEUE_MAX_ITEMS; i += 1) {
        enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: `n${i}` } }, undefined, now + 20 + i)
      }
      gate.open()
      const report = await drain
      const ids = loadQueueState(dir).items.map((item) => item.body.id)
      expect(sends).toBe(1)
      expect(ids).not.toContain('oldest')
      expect(ids).toHaveLength(OPERATOR_QUEUE_MAX_ITEMS)
      expect(report.dropped).toBe(1)
      expect(loadQueueState(dir).droppedSinceReport).toBe(0)
    } finally {
      gate.open()
    }
  })

  it('does not resurrect the rest of the queue when the file disappears during send', async () => {
    const now = 17_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      rmSync(queueFilePath(dir))
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      gate.open()
    }
  })

  it('does not drop a pre-enrolment item enqueued while send is pending', async () => {
    const now = 11_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'due' } }, { retryAfterMs: 0 }, now)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['due']))
      enqueuePreEnrolItem(dir, { path: '/v1/ingest', body: { id: 'pre' } }, now + 10)
      gate.open()
      await drain
      expect(started).toEqual(['due', 'pre'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      gate.open()
    }
  })

  it('does not let a drain started as another settles overlap a drain that was already waiting', async () => {
    const now = 18_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'seed' } }, { retryAfterMs: 0 }, now)
    const hold = openGate()
    let inSend = 0
    let maxInSend = 0
    const started: string[] = []
    const send = async (_path: string, body: Record<string, unknown>): Promise<QueueSendResult> => {
      inSend += 1
      maxInSend = Math.max(maxInSend, inSend)
      started.push(String(body.id))
      try {
        await hold.wait
      } finally {
        inSend -= 1
      }
      return { ok: true }
    }
    const first = drainOperatorQueue(dir, now + 10, send)
    const second = drainOperatorQueue(dir, now + 10, send)
    const third = first.then(() => {
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'late' } }, { retryAfterMs: 0 }, now)
      return drainOperatorQueue(dir, now + 10, send)
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['seed']))
      hold.open()
      await Promise.all([first, second, third])
      expect(maxInSend).toBe(1)
      expect(started).toEqual(['seed', 'late'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      hold.open()
      await Promise.allSettled([first, second, third])
    }
  })

  it('a drain that was already waiting does not restore items purged during the in-flight send', async () => {
    const now = 19_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const send = async (_path: string, body: Record<string, unknown>): Promise<QueueSendResult> => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    }
    const first = drainOperatorQueue(dir, now + 10, send)
    const second = drainOperatorQueue(dir, now + 10, send)
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      purgeOperatorQueue(dir)
      gate.open()
      await Promise.all([first, second])
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir).items).toEqual([])
    } finally {
      gate.open()
      await Promise.allSettled([first, second])
    }
  })

  it('keeps an item enqueued after the queue file is replaced during send', async () => {
    const now = 20_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      rmSync(queueFilePath(dir))
      enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'fresh' } }, undefined, now + 10)
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(loadQueueState(dir).items.map((item) => item.body.id)).toEqual(['fresh'])
    } finally {
      gate.open()
    }
  })

  it('does not replace an unreadable queue file after send', async () => {
    const now = 21_000_000
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'first' } }, { retryAfterMs: 0 }, now)
    enqueueOperatorItem(dir, { path: '/v1/ingest', body: { id: 'second' } }, { retryAfterMs: 0 }, now + 1)
    const gate = openGate()
    const started: string[] = []
    const drain = drainOperatorQueue(dir, now + 10, async (_path, body) => {
      started.push(String(body.id))
      await gate.wait
      return { ok: true }
    })
    const garbled = '{not-json'
    try {
      await vi.waitFor(() => expect(started).toEqual(['first']))
      writeFileSync(queueFilePath(dir), garbled)
      gate.open()
      await drain
      expect(started).toEqual(['first'])
      expect(readFileSync(queueFilePath(dir), 'utf8')).toBe(garbled)
    } finally {
      gate.open()
    }
  })
})
