import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8').replace(/\r\n/g, '\n')
const WIRING = read('cli-autoselect-wiring.ts')
const CORE = read('cli-autoselect.ts')
const INDEX = read('index.ts')

describe('P0 #2 wiring: detect at start and on open, never install', () => {
  it('uses the zero-token session probe (cliEnv scrubbing lives there), nothing that installs or signs in', () => {
    expect(WIRING).toMatch(/probe: checkCliSession/)
    for (const src of [WIRING, CORE]) {
      expect(src).not.toMatch(/\b(installCli|setupCli|loginCli|testCli|runCliStream|connectCliSession)\b/)
      expect(src).not.toMatch(/child_process|spawn\(|execFile/)
    }
  })

  it('runs at every launch whether or not a CLI is already connected, before the prewarm reads the flags', () => {
    const at = INDEX.indexOf("bootWork.run('warmCliSessions'")
    const block = INDEX.slice(at, at + 900)
    expect(block).toMatch(/await autoSelectCliSessions\(\)/)
    expect(block.indexOf('autoSelectCliSessions')).toBeLessThan(block.indexOf("s0.cliConnected['claude-cli']"))
    expect(block).toMatch(/notifySettingsChanged\(\)/)
  })

  it('runs when Settings > AI or the onboarding setup row asks (the verify handler), behind the same auth gate', () => {
    const at = INDEX.indexOf('ipcMain.handle(IPC.cliVerifySessions')
    const block = INDEX.slice(at, at + 420)
    expect(block.indexOf('requireAuth()')).toBeLessThan(block.indexOf('autoSelectCliSessions()'))
    expect(block.indexOf('autoSelectCliSessions()')).toBeLessThan(block.indexOf('verifyCliSessions()'))
  })

  it('is single-flighted and never rejects', () => {
    expect(WIRING).toMatch(/if \(inflight\) return inflight/)
    expect(WIRING).toMatch(/\.catch\(\(\) => false\)/)
  })
})
