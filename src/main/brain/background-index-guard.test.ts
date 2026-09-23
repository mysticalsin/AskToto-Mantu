import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { preflightBackgroundBrainIndex, runIfBackgroundBrainIndexReady } from './background-index-guard'

const uniquePath = (name: string): string => `/tmp/metis-mqa399-${name}-${Math.random().toString(36).slice(2)}/.brain/index.json`

describe('background brain index cloud preflight', () => {
  it('does not enter synchronous Brain work while an async file read remains pending', async () => {
    let finishRead!: (bytes: Buffer) => void
    let reads = 0
    let syncWorkCalls = 0
    const path = uniquePath('pending')
    const ops = {
      read: () => {
        reads++
        return new Promise<Buffer>((resolve) => { finishRead = resolve })
      },
      stat: async () => ({ isDirectory: () => true }),
      timeoutMs: 15
    }
    const ready = runIfBackgroundBrainIndexReady(path, () => { syncWorkCalls++ }, ops)
    expect(await ready).toBe(false)
    expect(syncWorkCalls).toBe(0)
    expect(await runIfBackgroundBrainIndexReady(path, () => { syncWorkCalls++ }, ops)).toBe(false)
    expect(syncWorkCalls).toBe(0)
    expect(reads).toBe(1)
    finishRead(Buffer.from('{}'))
  })

  it('allows a fully read and valid index', async () => {
    let syncWorkCalls = 0
    const ready = await preflightBackgroundBrainIndex(uniquePath('valid'), {
      read: async () => Buffer.from('{}'),
      stat: async () => ({ isDirectory: () => true }),
      timeoutMs: 15
    })
    expect(ready).toBe(true)
    const entered = await runIfBackgroundBrainIndexReady(uniquePath('valid-work'), () => { syncWorkCalls++ }, {
      read: async () => Buffer.from('{}'),
      stat: async () => ({ isDirectory: () => true }),
      timeoutMs: 15
    })
    expect(entered).toBe(true)
    expect(syncWorkCalls).toBe(1)
  })

  it('fails closed on a missing index when its meetings folder is unavailable', async () => {
    const ready = await preflightBackgroundBrainIndex(uniquePath('offline'), {
      read: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
      stat: async () => { throw Object.assign(new Error('offline'), { code: 'ENOENT' }) },
      timeoutMs: 15
    })
    expect(ready).toBe(false)
  })

  it('accepts a genuinely new index only when its meetings folder is available', async () => {
    const ready = await preflightBackgroundBrainIndex(uniquePath('new'), {
      read: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
      stat: async () => ({ isDirectory: () => true }),
      timeoutMs: 15
    })
    expect(ready).toBe(true)
  })

  it('fails closed on unreadable index content', async () => {
    const ready = await preflightBackgroundBrainIndex(uniquePath('invalid'), {
      read: async () => Buffer.from('{broken'),
      stat: async () => ({ isDirectory: () => true }),
      timeoutMs: 15
    })
    expect(ready).toBe(false)
  })

  it('keeps every launch Brain caller and the minute retry behind the same gate', () => {
    const source = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8')
    const tick = source.slice(source.indexOf('const runBrainTick = async'), source.indexOf('}, 15_000)', source.indexOf('const runBrainTick = async')))
    const guarded = tick.slice(tick.indexOf('const runSynchronousBrainWork'), tick.indexOf('    }\n    try {', tick.indexOf('const runSynchronousBrainWork')))
    for (const call of ['resumeBackfillIfPending()', 'catchUpIntelligenceIndexIfNeeded()', 'runConsolidationIfDue()', 'reconcileMeetingsInBackground()']) {
      expect(guarded).toContain(call)
    }
    expect(tick).toContain('runIfBackgroundBrainIndexReady(indexPath, runSynchronousBrainWork)')
    expect(tick).toContain('setInterval(() => { void runBrainTick() }, BRAIN_RECONCILE_MS)')
  })
})
