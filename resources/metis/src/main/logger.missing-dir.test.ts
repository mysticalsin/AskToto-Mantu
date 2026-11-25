/**
 * H-01: on a fresh or moved profile (ASKTOTO_USERDATA) the logs folder does not exist yet. The first audit write
 * must create it instead of failing with ENOENT and losing the record.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('first write into a profile with no logs folder (H-01)', () => {
  it('creates <userData>/logs and writes the audit record without an error event', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'metis-h01-'))
    roots.push(userData)
    expect(existsSync(join(userData, 'logs'))).toBe(false)
    vi.stubEnv('ASKTOTO_USERDATA', userData)
    vi.resetModules()
    const { auditLog, auditLogPath } = await import('./logger')
    const errors: unknown[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a) => void errors.push(a))
    auditLog('app.started' as never)
    spy.mockRestore()
    expect(auditLogPath()).toBe(join(userData, 'logs', 'audit.log'))
    expect(existsSync(join(userData, 'logs', 'audit.log'))).toBe(true)
    expect(readFileSync(auditLogPath(), 'utf8')).toContain('app.started')
    expect(errors).toEqual([])
  })
})
