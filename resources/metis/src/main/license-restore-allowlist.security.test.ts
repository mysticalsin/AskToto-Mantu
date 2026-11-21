import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStore } from '../../license-server/lib/store.mjs'

describe('METIS-10 license restore allowlist', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('drops unknown properties such as role when a license is restored', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-license-'))
    dirs.push(dir)
    const store = createStore(join(dir, 'licenses.json'))
    await store.load()
    store.replaceAll([
      {
        licenseKey: 'k',
        companyName: 'Synthetic Co',
        seatCap: 1,
        createdAt: 1,
        expiresAt: null,
        revoked: false,
        activations: [{ machineId: 'm', machineName: 'box', activatedAt: 1, lastSeenAt: 2, role: 'admin' }],
        contactName: 'Ada',
        contactEmail: 'ada@example.invalid',
        notes: 'synthetic',
        trial: false,
        role: 'admin'
      }
    ])
    const found = store.findByKey('k')
    expect(found).not.toBeNull()
    expect(found.role).toBeUndefined()
    expect(Object.keys(found)).not.toContain('role')
    expect(found.licenseKey).toBe('k')
    expect(found.companyName).toBe('Synthetic Co')
    expect(found.seatCap).toBe(1)
    expect(found.activations[0].machineId).toBe('m')
    expect(found.activations[0].role).toBeUndefined()
    await store.idle()
  })
})
