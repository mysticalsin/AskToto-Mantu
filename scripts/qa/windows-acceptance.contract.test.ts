import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECK_IDS } from './windows-acceptance/lib.mjs'

/**
 * Contract for .github/workflows/windows-acceptance.yml (WIN-ACC). Like the other workflow contracts it reads the
 * file as text: js-yaml is only a transitive dependency here, so a YAML parser would break on an unrelated lockfile
 * change (see ci-cost-gates.contract.test.ts).
 */
const root = join(__dirname, '..', '..')
const source = readFileSync(join(root, '.github', 'workflows', 'windows-acceptance.yml'), 'utf8').replace(/\r\n/g, '\n')
const runner = readFileSync(join(__dirname, 'windows-acceptance', 'checks.mjs'), 'utf8')
const lines = source.split('\n')

/** Lines of a top-level key's block (up to the next top-level key). */
function topLevel(key: string): string[] {
  const start = lines.findIndex((l) => l === `${key}:` || l.startsWith(`${key}: `))
  expect(start, `top-level key ${key}`).toBeGreaterThan(-1)
  const out = [lines[start]]
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !line.startsWith('#')) break
    out.push(line)
  }
  return out
}

const code = lines.filter((l) => !l.trim().startsWith('#')).join('\n')

describe('windows-acceptance.yml contract', () => {
  it('is named for the 2.12 acceptance lane', () => {
    expect(lines[0]).toBe('name: Windows acceptance (2.12)')
  })

  it('runs only on workflow_dispatch; a pull_request on its own path only registers it (M2-0501)', () => {
    const on = topLevel('on').join('\n')
    expect(on).toMatch(/^ {2}workflow_dispatch:/m)
    for (const trigger of ['push', 'pull_request_target', 'schedule', 'workflow_call', 'workflow_run', 'release']) {
      expect(on, trigger).not.toMatch(new RegExp(`^ {2}${trigger}:`, 'm'))
    }
    expect(
      on
        .split('\n')
        .filter((l) => /^ {2}\S/.test(l))
        .sort()
    ).toEqual(['  pull_request:', '  workflow_dispatch:'])
    // The registration trigger is scoped to this file alone and every job is skipped on it.
    expect(on).toMatch(/^ {2}pull_request:\n {4}paths:\n {6}- \.github\/workflows\/windows-acceptance\.yml\n?$/m)
    const ifs = code.match(/^ {4}if: .*$/gm) ?? []
    expect(ifs.length).toBeGreaterThan(0)
    for (const line of ifs) expect(line).toBe("    if: github.event_name == 'workflow_dispatch'")
  })

  it('references no secret at all', () => {
    expect(code).not.toMatch(/secrets\./)
    expect(code).not.toMatch(/^\s*secrets:/m)
    expect(code).not.toMatch(/secrets:\s*inherit/)
    // So no job needs an environment (ci-release-gates.contract.test.ts binds environments to secret use).
    expect(code).not.toMatch(/^\s*environment:/m)
  })

  it('grants read-only repository permissions and nothing writable', () => {
    expect(topLevel('permissions').filter((l) => l.trim() !== '')).toEqual(['permissions:', '  contents: read'])
    expect(code).not.toMatch(/:\s*write\b/)
    expect(code).not.toMatch(/^\s{4,}permissions:/m)
  })

  it('runs every job on a hosted Windows runner', () => {
    const runsOn = code.match(/^\s*runs-on:\s*(.+)$/gm) ?? []
    expect(runsOn.length).toBeGreaterThan(0)
    for (const entry of runsOn) expect(entry).toMatch(/runs-on:\s*windows-latest\s*$/)
    expect(code).not.toMatch(/self-hosted/)
  })

  it('bounds the job and every check step by a timeout', () => {
    const job = /^ {4}timeout-minutes:\s*(\d+)$/m.exec(code)
    expect(job).not.toBeNull()
    expect(Number(job![1])).toBeLessThanOrEqual(240)
    for (const id of CHECK_IDS.filter((id) => id !== 'build-install')) {
      const at = lines.findIndex((l) => l.includes(`id: ${id}`))
      expect(at, `step id ${id}`).toBeGreaterThan(-1)
      expect(lines.slice(at, at + 6).join('\n'), id).toMatch(/timeout-minutes:\s*\d+/)
    }
  })

  it('uses the pinned Node and pinned actions', () => {
    const nvmrc = readFileSync(join(root, '.nvmrc'), 'utf8').trim()
    expect(code).toContain(`node-version: ${nvmrc}`)
    const uses = code.match(/^\s*-?\s*uses:\s*(\S+)/gm) ?? []
    expect(uses.length).toBeGreaterThan(0)
    for (const entry of uses) expect(entry).toMatch(/@[0-9a-f]{40}\b/)
  })

  it('uploads exactly one report artifact, even after a failure', () => {
    const at = lines.findIndex((l) => l.includes('actions/upload-artifact@'))
    expect(at).toBeGreaterThan(-1)
    expect(lines.filter((l) => l.includes('actions/upload-artifact@'))).toHaveLength(1)
    const step = lines.slice(at - 1, at + 10).join('\n')
    expect(step).toMatch(/name:\s*windows-acceptance-report/)
    expect(step).toMatch(/path:\s*acceptance-report\//)
    expect(step).toMatch(/if:.*always\(\)/)
    expect(step).toMatch(/if-no-files-found:\s*error/)
  })

  it('assembles the report and cleans up even when a check fails', () => {
    for (const command of ['assemble', 'cleanup']) {
      const at = lines.findIndex((l) => l.includes(`checks.mjs ${command}`))
      expect(at, command).toBeGreaterThan(-1)
      expect(lines.slice(Math.max(0, at - 6), at).join('\n'), command).toMatch(/if:.*always\(\)/)
    }
  })

  it('invokes each of the eight check ids exactly once and the runner implements them', () => {
    expect(CHECK_IDS).toHaveLength(8)
    expect([...CHECK_IDS].sort()).toEqual(
      [
        'build-install',
        'defender',
        'dpapi-cross-user',
        'hostile-profile',
        'long-paths',
        'orphan-processes',
        'tls-inspection',
        'writable-server-folder'
      ].sort()
    )
    for (const id of CHECK_IDS) {
      const calls = code.match(new RegExp(`checks\\.mjs ${id}\\b`, 'g')) ?? []
      expect(calls, id).toHaveLength(1)
      // [,\r\n]: a Windows checkout with autocrlf ends the line with \r before \n (PR #630 triage item B).
      const implemented = new RegExp(`(^|\\n)\\s+('${id}': \\w+|${id})[,\\r\\n]`)
      expect(runner, id).toMatch(implemented)
      expect(runner.replace(/\r?\n/g, '\r\n'), `${id} (CRLF checkout)`).toMatch(implemented)
    }
  })

  it('never prints or exports the in-run password outside the masked GITHUB_ENV write', () => {
    expect(code).not.toMatch(/ACC_PW/)
    expect(runner).toMatch(/::add-mask::/)
    // The runner may only put the password in GITHUB_ENV after masking it.
    expect(runner.indexOf('::add-mask::')).toBeLessThan(runner.indexOf('ACC_PW=${password}'))
  })
})
