import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { WINDOWS_PROCESS_LIST_SCRIPT } from './reaper'
import { WINDOWS_PROCESS_QUERY_TIMEOUT_MS } from './registry'

// Found on a Mantu Windows PC (2026-11-12, 362 processes): the listing ran one Win32_Process CIM query PER process
// (57.6 s) under a 10 s timeout, so it always failed. The boot reaper and the sidecar registry then could not identify
// processes, and the on-device model never started ("Could not start the answer."). One query takes ~0.2 s.
describe('Windows process listing script', () => {
  it('queries Win32_Process once, before the loop, never per process', () => {
    const script = WINDOWS_PROCESS_LIST_SCRIPT
    expect(script.match(/Get-CimInstance Win32_Process/g)).toHaveLength(1)
    expect(script).not.toMatch(/-Filter "ProcessId=/)
    expect(script.indexOf('Get-CimInstance Win32_Process')).toBeLessThan(script.indexOf('foreach ($p in Get-Process)'))
  })

  it.runIf(process.platform === 'win32')(
    'lists this machine within the time the reaper gives it',
    () => {
      const list = (): { stdout: string; elapsed: number } => {
        const started = Date.now()
        const stdout = execFileSync(
          `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_LIST_SCRIPT],
          { encoding: 'utf8', timeout: 30_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
        )
        return { stdout, elapsed: Date.now() - started }
      }
      // The first PowerShell on a machine also starts Windows' own query service: 16 s on a hosted PC with every core
      // at work, 1.3 s as a rule. That is asked again; one query per process is slow every time.
      const first = list()
      const { stdout, elapsed } = first.elapsed < WINDOWS_PROCESS_QUERY_TIMEOUT_MS ? first : list()
      const items = JSON.parse(stdout.trim()) as Array<{
        pid: number
        ppid: number
        osStartTime: string
        exeRealpath: string
      }>
      expect(Array.isArray(items)).toBe(true)
      expect(items.length).toBeGreaterThan(0)
      const self = items.find((item) => item.pid === process.pid)
      expect(self?.exeRealpath.toLowerCase()).toContain('node')
      expect(self?.ppid).toBeGreaterThan(0)
      expect(elapsed).toBeLessThan(WINDOWS_PROCESS_QUERY_TIMEOUT_MS)
    },
    70_000
  )
})

describe('Windows process query budget', () => {
  it('leaves headroom over the ~2.5 s a PowerShell identity call takes on a busy laptop', async () => {
    const { WINDOWS_PROCESS_QUERY_TIMEOUT_MS } = await import('./registry')
    expect(WINDOWS_PROCESS_QUERY_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000)
  })
})
