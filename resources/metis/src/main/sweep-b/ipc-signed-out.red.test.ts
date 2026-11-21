/**
 * Sweep B red tests. IPC-2 and IPC-3: signed-out main-window handlers must call requireAuth()
 * before reading a Dust keychain session or deleting the member-license cache.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const indexSrc = readFileSync(join(__dirname, '../index.ts'), 'utf8')

function handlerSource(marker: string): string {
  const start = indexSrc.indexOf(marker)
  if (start < 0) throw new Error(`missing handler ${marker}`)
  const next = indexSrc.indexOf('ipcMain.handle(', start + marker.length)
  return indexSrc.slice(start, next === -1 ? undefined : next)
}

describe('signed-out IPC stays closed', () => {
  it('dustProbeSession refuses before importDustCliSession', () => {
    const body = handlerSource('ipcMain.handle(IPC.dustProbeSession')
    expect(body).toContain('importDustCliSession')
    const gate = body.indexOf('requireAuth()')
    const read = body.indexOf('importDustCliSession')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(read)
  })

  it('memberLicenseDeactivate refuses before deactivateMemberLicense', () => {
    const body = handlerSource('ipcMain.handle(IPC.memberLicenseDeactivate')
    expect(body).toContain('deactivateMemberLicense')
    const gate = body.indexOf('requireAuth()')
    const clear = body.indexOf('deactivateMemberLicense')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(clear)
  })
})
