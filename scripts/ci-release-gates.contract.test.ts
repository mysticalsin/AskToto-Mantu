/**
 * ci-release-gates.contract.test.ts — SEC-T H6 / M7.
 *
 * H6: every job that reads signing, notarization or publishing secrets must declare a GitHub
 * `environment:` so the secrets can be bound to a protected environment with required reviewers.
 * A self-hosted runner job must never be reachable from pull_request / fork events.
 * M7: the release lane's dependency audit blocks high AND critical (through check-audit.mjs).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const workflowDir = join(root, '.github', 'workflows')

const SENSITIVE_SECRET =
  /secrets\.(CSC_LINK|CSC_KEY_PASSWORD|APPLE_[A-Z_]+|WIN_CSC_[A-Z_]+|GH_TOKEN|METIS_PROGRAM_TOKEN|METIS_OPERATOR_ENROLL_TOKEN(?:_QA)?|QA_MAC_SIGNING)\b/

interface Job {
  file: string
  id: string
  text: string
}

function loadWorkflows(): { file: string; header: string; jobs: Job[] }[] {
  return readdirSync(workflowDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((file) => {
      const lines = readFileSync(join(workflowDir, file), 'utf8').split('\n')
      const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l))
      if (jobsAt < 0) return { file, header: lines.join('\n'), jobs: [] }
      const jobs: Job[] = []
      let current: { id: string; lines: string[] } | null = null
      for (const line of lines.slice(jobsAt + 1)) {
        const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
        if (m) {
          if (current) jobs.push({ file, id: current.id, text: current.lines.join('\n') })
          current = { id: m[1], lines: [] }
        } else if (current) current.lines.push(line)
      }
      if (current) jobs.push({ file, id: current.id, text: current.lines.join('\n') })
      return { file, header: lines.slice(0, jobsAt).join('\n'), jobs }
    })
}

const workflows = loadWorkflows()
const allJobs = workflows.flatMap((w) => w.jobs)
const hasEnvironment = (job: Job) => /^ {4}environment:\s*\S+/m.test(job.text)

describe('H6 — release secrets are bound to a GitHub Environment', () => {
  it('finds the workflow jobs this contract scans', () => {
    expect(allJobs.length).toBeGreaterThan(20)
    expect(allJobs.some((j) => j.file === 'release.yml' && j.id === 'release-macos')).toBe(true)
  })

  it('no workflow exposes those secrets at workflow level', () => {
    for (const w of workflows) expect(SENSITIVE_SECRET.test(w.header), w.file).toBe(false)
  })

  it('every job that references signing/notarization/publishing secrets declares environment:', () => {
    const offenders = allJobs
      .filter((j) => SENSITIVE_SECRET.test(j.text) && !hasEnvironment(j))
      .map((j) => `${j.file}:${j.id}`)
    expect(offenders).toEqual([])
  })
})

describe('H6 — no workflow names the owner self-hosted runner', () => {
  // A `if: ${{ false }}` hold protects nothing: a pull request that edits the workflow can drop it.
  // So the runner reference itself must not exist in this public repository.
  const rawWorkflows = readdirSync(workflowDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((file) => ({ file, text: readFileSync(join(workflowDir, file), 'utf8') }))

  it('reads the workflow files this contract scans', () => {
    expect(rawWorkflows.length).toBeGreaterThan(5)
    expect(rawWorkflows.some((w) => w.file === 'qa-candidate.yml')).toBe(true)
  })

  it('no workflow contains self-hosted or metis-owner-mac anywhere (jobs, labels or comments)', () => {
    const offenders = rawWorkflows.filter((w) => /self-hosted|metis-owner-mac/i.test(w.text)).map((w) => w.file)
    expect(offenders).toEqual([])
  })

  it('no job relies on an `if: ${{ false }}` hold to stay off', () => {
    const held = allJobs
      .filter((j) => /^ {4}if:\s*\$\{\{\s*false\s*\}\}\s*$/m.test(j.text))
      .map((j) => `${j.file}:${j.id}`)
    expect(held).toEqual([])
  })

  it('every job runs on a GitHub-hosted runner label', () => {
    const offenders = allJobs
      .filter((j) => {
        const runsOn = /^ {4}runs-on:\s*(.+)$/m.exec(j.text)?.[1]
        // Reusable-workflow callers have no runs-on; anything declared must be a hosted label or a matrix reference.
        return runsOn !== undefined && !/^(?:\$\{\{.*\}\}|(?:ubuntu|macos|windows)-[\w.-]+)\s*$/.test(runsOn.trim())
      })
      .map((j) => `${j.file}:${j.id}`)
    expect(offenders).toEqual([])
  })
})

describe('M7 — the release audit gate blocks high and critical', () => {
  const release = readFileSync(join(workflowDir, 'release.yml'), 'utf8')

  it('release.yml runs check-audit.mjs, not a critical-only audit', () => {
    expect(release).toMatch(/run: node scripts\/check-audit\.mjs/)
    expect(release).not.toMatch(/npm audit --audit-level=critical/)
  })

  it('M7: the qa-candidate lane audits dependencies before any build job can start', () => {
    const guard = allJobs.find((j) => j.file === 'qa-candidate.yml' && j.id === 'guard')
    expect(guard, 'qa-candidate.yml guard job').toBeDefined()
    expect(guard?.text).toMatch(/run: npm ci --ignore-scripts/)
    expect(guard?.text).toMatch(/run: node scripts\/check-audit\.mjs/)
    const build = allJobs.filter((j) => j.file === 'qa-candidate.yml' && /^ {4}needs:\s*guard\s*$/m.test(j.text))
    expect(build.length).toBeGreaterThan(0)
  })

  it('check-audit.mjs fails on high and critical and has no blanket high pass', () => {
    const gate = readFileSync(join(root, 'scripts', 'check-audit.mjs'), 'utf8')
    expect(gate).toContain("v.severity !== 'high' && v.severity !== 'critical'")
    expect(gate).toMatch(/nodes\.length > 0 && nodes\.every\(isPrunedNode\)/)
  })
})
