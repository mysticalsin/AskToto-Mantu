import { describe, expect, it } from 'vitest'
import { DATA_STORES, type DataStoreId } from '@shared/data-store-inventory'
import { reportsToOrganisation, runErasure, type ErasureDeps, type StoreEraser } from './erasure-orchestrator'

const ok = (count = 1): StoreEraser => ({ erase: async () => ({ outcome: 'erased', count }) })

function allErasers(log: string[] = []): Partial<Record<DataStoreId, StoreEraser>> {
  const map: Partial<Record<DataStoreId, StoreEraser>> = {}
  for (const entry of DATA_STORES) {
    if (entry.erase !== 'delete') continue
    map[entry.id] = {
      erase: async () => {
        log.push(`erase:${entry.id}:p${entry.phase}`)
        return { outcome: 'erased', count: 1 }
      }
    }
  }
  return map
}

function deps(over: Partial<ErasureDeps> = {}): ErasureDeps & { audits: Record<string, unknown>[] } {
  const audits: Record<string, unknown>[] = []
  let n = 0
  return {
    erasers: allErasers(),
    writeFence: async () => true,
    quiesce: async () => undefined,
    now: () => 1_000 + n++,
    newId: () => 'a'.repeat(32),
    audit: (record) => void audits.push(record),
    audits,
    ...over
  }
}

describe('runErasure (G82)', () => {
  it('phases in order, fence before phase 2', async () => {
    const log: string[] = []
    await runErasure(
      deps({
        erasers: allErasers(log),
        writeFence: async () => {
          log.push('fence')
          return true
        },
        quiesce: async () => void log.push('quiesce')
      })
    )
    expect(log[0]).toBe('fence')
    expect(log[1]).toBe('quiesce')
    const phases = log.filter((l) => l.startsWith('erase:')).map((l) => Number(l.split(':p')[1]))
    expect(phases).toEqual([...phases].sort((a, b) => a - b))
    expect(log.indexOf('fence')).toBeLessThan(log.findIndex((l) => l.includes(':p2')))
  })

  it('one failure never stops the rest', async () => {
    const erasers = allErasers()
    erasers.assistants = {
      erase: async () => {
        throw new Error('/Users/someone/secret.bin could not be removed for a@b.com')
      }
    }
    const result = await runErasure(deps({ erasers }))
    expect(result.stores.find((s) => s.store === 'assistants')?.outcome).toBe('failed')
    expect(result.stores.find((s) => s.store === 'user-memory')?.outcome).toBe('erased')
    expect(result.failed).toBe(1)
  })

  it('shared eraser runs once', async () => {
    let runs = 0
    const shared: StoreEraser = {
      erase: async () => {
        runs += 1
        return { outcome: 'erased', count: 2 }
      }
    }
    const erasers = allErasers()
    erasers.brain = shared
    erasers['brain-backup'] = shared
    erasers['brain-preserved'] = shared
    const result = await runErasure(deps({ erasers }))
    expect(runs).toBe(1)
    expect(result.stores.filter((s) => s.store.startsWith('brain')).every((s) => s.outcome === 'erased')).toBe(true)
  })

  it('missing eraser is failed', async () => {
    const erasers = allErasers()
    delete erasers.voiceprints
    const result = await runErasure(deps({ erasers }))
    expect(result.stores.find((s) => s.store === 'voiceprints')?.outcome).toBe('failed')
    expect(result.exceptions).toContainEqual({ store: 'voiceprints', code: 'no-eraser' })
  })

  it('verify turns still-present into failed', async () => {
    const erasers = allErasers()
    erasers.meetings = { erase: async () => ({ outcome: 'erased', count: 3 }), present: async () => true }
    const result = await runErasure(deps({ erasers }))
    expect(result.stores.find((s) => s.store === 'meetings')?.outcome).toBe('failed')
    expect(result.exceptions).toContainEqual({ store: 'meetings', code: 'still-present' })
  })

  it('names retained and external exceptions', async () => {
    const result = await runErasure(deps())
    expect(result.stores.find((s) => s.store === 'audit-log')?.outcome).toBe('retained')
    expect(result.stores.find((s) => s.store === 'operator-records')?.outcome).toBe('external-pending')
    expect(result.exceptions).toContainEqual({ store: 'operator-records', code: 'operator-endpoint-missing' })
    expect(result.exceptions).toContainEqual({ store: 'cloud-sync-copies', code: 'cloud-sync-recycle-bin' })
  })

  it('names memory outside this computer only when there can be some', async () => {
    const codes = async (memoryServer: () => boolean, organisation: () => boolean): Promise<string[]> =>
      (await runErasure(deps({ outside: { memoryServer, organisation } }))).exceptions.map((e) => e.code)
    const none = await codes(
      () => false,
      () => false
    )
    expect(none).not.toContain('memory-server-owner-delete-missing')
    expect(none).not.toContain('operator-endpoint-missing')
    expect(none).toContain('cloud-sync-recycle-bin')
    const both = await codes(
      () => true,
      () => true
    )
    expect(both).toContain('memory-server-owner-delete-missing')
    expect(both).toContain('operator-endpoint-missing')
    const unknown = (): boolean => {
      throw new Error('settings unreadable')
    }
    expect(await codes(unknown, unknown)).toEqual(both)
  })

  it('still names the organisation records when the erasure itself removes the enrolment', async () => {
    let enrolment: 'enrolled' | 'unenrolled' = 'enrolled'
    const erasers = allErasers()
    erasers.credentials = {
      erase: async () => {
        enrolment = 'unenrolled'
        return { outcome: 'erased' }
      }
    }
    const organisation = (): boolean => reportsToOrganisation({ operatorEnrollState: enrolment }, {})
    const result = await runErasure(deps({ erasers, outside: { memoryServer: () => false, organisation } }))
    expect(enrolment).toBe('unenrolled')
    expect(result.exceptions.map((e) => e.code)).toContain('operator-endpoint-missing')
  })

  it('knows a computer that reports to an organisation', () => {
    expect(reportsToOrganisation({}, {})).toBe(false)
    expect(reportsToOrganisation({ operatorEnrollState: 'unenrolled' }, {})).toBe(false)
    expect(reportsToOrganisation({ operatorEnrollState: 'enrolled' }, {})).toBe(true)
    expect(reportsToOrganisation({ operatorEnrollState: 'revoked' }, {})).toBe(true)
    expect(reportsToOrganisation({ operatorIngestSecret: 'secret' }, {})).toBe(true)
  })

  it('a fence that cannot be written erases nothing', async () => {
    const log: string[] = []
    const result = await runErasure(deps({ erasers: allErasers(log), writeFence: async () => false }))
    expect(log).toEqual([])
    expect(result.failed).toBeGreaterThan(0)
    expect(result.exceptions).toContainEqual({ store: 'identity', code: 'fence-write-failed' })
  })

  it('receipt and audit carry no path, email or error text', async () => {
    const erasers = allErasers()
    erasers.assistants = {
      erase: async () => {
        throw new Error('/Users/someone/secret.bin a@b.com')
      }
    }
    erasers.meetings = ok(4)
    const d = deps({ erasers })
    const result = await runErasure(d)
    const text = JSON.stringify([result, d.audits])
    expect(text).not.toMatch(/\/Users|a@b\.com|secret/)
    expect(d.audits.length).toBe(1)
  })

  it('an owner change fails every row not yet run with owner-changed, and runs nothing more', async () => {
    const log: string[] = []
    let current = true
    const erasers = allErasers(log)
    erasers.meetings = {
      erase: async () => {
        log.push('erase:meetings:p2')
        current = false
        return { outcome: 'erased', count: 1 }
      }
    }
    const result = await runErasure(deps({ erasers, ownerCurrent: () => current }))
    expect(log.filter((l) => l.startsWith('erase:')).at(-1)).toBe('erase:meetings:p2')
    expect(result.stores.find((s) => s.store === 'assistants')?.outcome).toBe('failed')
    expect(result.exceptions).toContainEqual({ store: 'assistants', code: 'owner-changed' })
    expect(result.failed).toBeGreaterThan(0)
  })

  it('an owner change before the probes fails a probed row with owner-changed instead of trusting its eraser', async () => {
    let current = true
    const erasers = allErasers()
    erasers.meetings = { erase: async () => ({ outcome: 'erased', count: 3 }), present: async () => false }
    // crash-logs runs in a late phase, so every earlier row ran while the owner was still in force.
    erasers['crash-logs'] = {
      erase: async () => {
        current = false
        return { outcome: 'erased', count: 1 }
      },
      present: async () => false
    }
    const result = await runErasure(deps({ erasers, ownerCurrent: () => current }))
    expect(result.stores.find((s) => s.store === 'meetings')?.outcome).toBe('failed')
    expect(result.exceptions).toContainEqual({ store: 'meetings', code: 'owner-changed' })
  })
})
