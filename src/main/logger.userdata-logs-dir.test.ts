import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron')

const userData = mkdtempSync(join(tmpdir(), 'metis-logger-userdata-'))
const logs = join(userData, 'logs')

afterAll(() => rmSync(userData, { recursive: true, force: true }))

/**
 * QA blocker 3: with ASKTOTO_USERDATA set, main.log and audit.log failed with ENOENT (50 times in one QA run)
 * because the logs folder was missing at write time and electron-log only creates it once per path.
 */
describe('QA blocker 3: logs folder under ASKTOTO_USERDATA', () => {
  it('creates the folder before the first write and recreates it when it disappears', async () => {
    vi.stubEnv('ASKTOTO_USERDATA', userData)
    vi.resetModules()
    const { auditLog, mainLog } = await import('./logger')

    expect(existsSync(logs)).toBe(false)
    mainLog.info('first line')
    auditLog('key.set', { probe: 'first' })
    expect(readFileSync(join(logs, 'main.log'), 'utf8')).toContain('first line')
    expect(readFileSync(join(logs, 'audit.log'), 'utf8')).toContain('first')

    rmSync(logs, { recursive: true, force: true })
    mainLog.info('second line')
    auditLog('key.set', { probe: 'second' })
    expect(readFileSync(join(logs, 'main.log'), 'utf8')).toContain('second line')
    expect(readFileSync(join(logs, 'audit.log'), 'utf8')).toContain('second')
  })
})
