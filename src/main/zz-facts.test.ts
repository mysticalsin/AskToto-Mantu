// Throwaway: what the permission question answers for ordinary programs on a real Windows PC, and how long it takes.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { describe, expect, it, vi } from 'vitest'
vi.mock('electron')
import { aclProbeCommand, isPathAdminOnlyWritableAsync } from './win-security'

const say = (...words: unknown[]): void => console.log('FACT', ...words)
const planned = Buffer.from(readFileSync('zz-script.ps1', 'utf8'), 'utf16le').toString('base64')

describe('facts', () => {
  it('programs', async () => {
    for (const path of [
      'C:\\Windows\\System32\\cmd.exe',
      'C:\\Windows\\System32',
      'C:\\Program Files',
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\cmd',
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Program Files\\nodejs',
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'C:\\Program Files\\Windows Defender'
    ]) {
      if (!existsSync(path)) {
        say('program', path, 'is not there')
        continue
      }
      const { command, args, env } = aclProbeCommand(path)
      const ask = (script: string): string =>
        execFileSync(command, [...args.slice(0, 3), script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
      say('program', path, '| counts as written by administrators only:', await isPathAdminOnlyWritableAsync(path))
      say('   as it is  ', ask(args[3]).slice(0, 1100))
      say('   as planned', ask(planned).slice(0, 1100))
    }
  }, 120_000)

  it('how long', () => {
    const file = 'C:\\ProgramData\\zz-time.json'
    writeFileSync(file, '{"allowNoSso":true}')
    const { command, args, env } = aclProbeCommand(file)
    const times: Record<string, number[]> = { asItIs: [], asPlanned: [] }
    const once = (name: string, script: string): string => {
      const at = performance.now()
      const out = execFileSync(command, [...args.slice(0, 3), script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
      times[name].push(Math.round(performance.now() - at))
      return out.trim()
    }
    say('as it is', once('asItIs', args[3]))
    say('as planned', once('asPlanned', planned))
    for (let i = 0; i < 25; i++) {
      once('asItIs', args[3])
      once('asPlanned', planned)
    }
    for (const [name, list] of Object.entries(times)) {
      const sorted = list.slice(1).sort((a, b) => a - b)
      say('time', name, 'first', list[0], 'ms, then middle', sorted[Math.floor(sorted.length / 2)], 'most', sorted.at(-1), 'ms of', sorted.length)
    }
    rmSync(file, { force: true })
    expect(times.asPlanned.length).toBe(26)
  }, 240_000)
})
