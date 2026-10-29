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
const runner = readFileSync(join(__dirname, 'windows-acceptance', 'checks.mjs'), 'utf8').replace(/\r\n/g, '\n')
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
    // The Windows 11 leg alone also runs after an x64-leg FAIL row (still workflow_dispatch only, never on the PR).
    const win11If =
      "    if: ${{ !cancelled() && github.event_name == 'workflow_dispatch' && needs.acceptance.result != 'skipped' }}"
    for (const line of ifs) expect(["    if: github.event_name == 'workflow_dispatch'", win11If]).toContain(line)
    expect(ifs.filter((l) => l === win11If)).toHaveLength(1)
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
    // Exactly two legs: the x64 Windows Server job and the Windows 11 ARM64 job.
    expect(runsOn.map((entry) => entry.replace(/^\s*runs-on:\s*/, '').trim())).toEqual([
      'windows-latest',
      'windows-11-arm'
    ])
    expect(code).not.toMatch(/self-hosted/)
  })

  it('bounds the job and every check step by a timeout', () => {
    const jobTimeouts = [...code.matchAll(/^ {4}timeout-minutes:\s*(\d+)$/gm)].map((m) => Number(m[1]))
    expect(jobTimeouts).toHaveLength(2)
    for (const minutes of jobTimeouts) expect(minutes).toBeLessThanOrEqual(240)
    for (const id of CHECK_IDS.filter((id) => id !== 'build-install')) {
      const ats = lines.flatMap((l, i) => (l.includes(`id: ${id}`) ? [i] : []))
      expect(ats, `step id ${id} in both jobs`).toHaveLength(2)
      for (const at of ats) expect(lines.slice(at, at + 6).join('\n'), id).toMatch(/timeout-minutes:\s*\d+/)
    }
  })

  it('uses the pinned Node and pinned actions', () => {
    const nvmrc = readFileSync(join(root, '.nvmrc'), 'utf8').trim()
    expect(code).toContain(`node-version: ${nvmrc}`)
    const uses = code.match(/^\s*-?\s*uses:\s*(\S+)/gm) ?? []
    expect(uses.length).toBeGreaterThan(0)
    for (const entry of uses) expect(entry).toMatch(/@[0-9a-f]{40}\b/)
  })

  it('uploads exactly one report artifact per leg, even after a failure', () => {
    const uploads = lines.flatMap((l, i) => (l.includes('actions/upload-artifact@') ? [i] : []))
    // Two report uploads plus two hand-offs from the x64 job to the Windows 11 job: the Setup and the QA-identity app.
    expect(uploads).toHaveLength(4)
    const steps = uploads.map((at) => lines.slice(at - 1, at + 10).join('\n'))
    const reports = steps.filter((step) => /path:\s*acceptance-report\//.test(step))
    expect(reports).toHaveLength(2)
    expect(reports.map((step) => /name:\s*(windows-acceptance-report\S*)/.exec(step)![1])).toEqual([
      'windows-acceptance-report',
      'windows-acceptance-report-win11'
    ])
    for (const step of reports) {
      expect(step).toMatch(/if:.*always\(\)/)
      expect(step).toMatch(/if-no-files-found:\s*error/)
    }
    const handoffs = steps.filter((step) => !/path:\s*acceptance-report\//.test(step))
    expect(handoffs).toHaveLength(2)
    const setup = handoffs.filter((step) => /name:\s*windows-setup-x64\n/.test(step))
    expect(setup).toHaveLength(1)
    expect(setup[0]).toMatch(/path:\s*setup-x64\//)
    expect(setup[0]).toMatch(/retention-days:\s*[1-7]\b/)
    // WIN-TLS: the QA-identity unpacked app the tls-inspection check drives (the shipped Setup has no QA seam).
    const qaApp = handoffs.filter((step) => /name:\s*windows-qa-app-x64\n/.test(step))
    expect(qaApp).toHaveLength(1)
    expect(qaApp[0]).toMatch(/path:\s*release\/qa-win\/win-unpacked\//)
    expect(qaApp[0]).toMatch(/retention-days:\s*[1-7]\b/)
  })

  it('adds a Windows 11 ARM64 leg that reuses the x64 Setup and says so in its report', () => {
    const at = lines.findIndex((l) => l === '  acceptance-win11:')
    expect(at).toBeGreaterThan(-1)
    const job = lines.slice(at).join('\n')
    expect(job).toMatch(/^ {4}runs-on: windows-11-arm$/m)
    expect(job).toMatch(/^ {4}needs: acceptance$/m)
    expect(job.split('\n')).toContain(
      "    if: ${{ !cancelled() && github.event_name == 'workflow_dispatch' && needs.acceptance.result != 'skipped' }}"
    )
    expect(job).toMatch(/^ {4}timeout-minutes: 180$/m)
    expect(job).toMatch(/ACC_LEG: win11-arm64/)
    expect(job).toMatch(/ACC_SETUP_ORIGIN: job1-artifact/)
    expect(job).toMatch(/architecture: arm64/)
    expect(job).toMatch(/npm ci --ignore-scripts/)
    expect(job).toMatch(/actions\/download-artifact@[0-9a-f]{40}[\s\S]*name: windows-setup-x64/)
    // The Setup is verified, never rebuilt, on this leg.
    expect(job).toMatch(/SHA256SUMS/)
    expect(job).not.toMatch(/dist:win/)
    for (const id of CHECK_IDS) expect(job.match(new RegExp(`checks\\.mjs ${id}\\b`, 'g')) ?? [], id).toHaveLength(1)
    // The x64 job does not depend on the Windows 11 job.
    expect(lines.slice(0, at).join('\n')).not.toMatch(/^ {4}needs:/m)
  })

  it('assembles the report and cleans up even when a check fails', () => {
    for (const command of ['assemble', 'cleanup']) {
      const at = lines.findIndex((l) => l.includes(`checks.mjs ${command}`))
      expect(at, command).toBeGreaterThan(-1)
      expect(lines.slice(Math.max(0, at - 6), at).join('\n'), command).toMatch(/if:.*always\(\)/)
    }
  })

  it('invokes each of the eight check ids exactly once per leg and the runner implements them', () => {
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
      expect(calls, id).toHaveLength(2) // once per leg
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

describe('windows-acceptance driven app (inspectable copy)', () => {
  const lifecycle = readFileSync(join(__dirname, 'windows-acceptance', 'lifecycle.mjs'), 'utf8').replace(/\r\n/g, '\n')

  it('drives an inspectable copy for every lifecycle launch and records it', () => {
    expect(lifecycle).toMatch(/prepareCopy = prepareInspectableCopy/)
    expect(lifecycle).toMatch(/spawn\(driveExe, appArgs/)
    expect(lifecycle).toMatch(/filePath: driveExe/)
    expect(lifecycle).not.toMatch(/spawn\(executable,/)
    expect(lifecycle).toMatch(/drivenApp: obs\.drivenApp/)
  })

  it('keeps the shipped-binary measurements on the shipped files', () => {
    // Defender scans the installed directory, the installer sha is the setup's, orphans are counted by image name.
    expect(runner).toMatch(/Start-MpScan -ScanType CustomScan -ScanPath '\$\{installDir\}'/)
    expect(runner).toMatch(/ACC_SETUP_SHA256/)
    expect(runner).not.toMatch(/prepareInspectableCopy/)
    expect(lifecycle).toMatch(
      /STRAY_ROLES = Object\.freeze\(\['node\.exe', 'cmd\.exe', 'metis\.exe', 'llama-server\.exe'\]\)/
    )
  })
})
