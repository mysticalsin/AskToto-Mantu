import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')
const BUILD_YML = readFileSync(join(ROOT, '.github', 'workflows', 'build.yml'), 'utf8')
const RELEASE_YML = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')

const TRUSTED_EVENT_GUARD =
  "(github.event_name == 'push' || github.event_name == 'workflow_dispatch' || " +
  "(github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository))"

function jobRunsOn(workflow: string): Map<string, string> {
  const result = new Map<string, string>()
  let inJobs = false
  let currentJob: string | null = null
  for (const rawLine of workflow.split(/\r?\n/)) {
    if (!inJobs) {
      if (rawLine === 'jobs:') inJobs = true
      continue
    }
    if (/^[A-Za-z0-9_-]+:/.test(rawLine)) break
    const jobMatch = rawLine.match(/^  ([A-Za-z0-9_-]+):\s*$/)
    if (jobMatch) {
      currentJob = jobMatch[1]
      continue
    }
    const runsOnMatch = rawLine.match(/^    runs-on:\s*(.+?)\s*$/)
    if (currentJob && runsOnMatch) {
      result.set(currentJob, runsOnMatch[1])
    }
  }
  return result
}

describe('build.yml fork-safe runner overrides', () => {
  const runsOnByJob = jobRunsOn(BUILD_YML)

  it('keeps lightweight orchestration and github-hosted lint jobs on stock ubuntu-latest', () => {
    for (const job of ['changes', 'quality-ubuntu', 'quality-windows', 'quality-macos', 'quality', 'lint']) {
      expect(runsOnByJob.get(job), job).toBe('ubuntu-latest')
    }
  })

  it('keeps host-mutating Windows jobs requiring RUNNER_ENVIRONMENT=github-hosted on stock windows-latest', () => {
    for (const job of ['build-windows', 'build-windows-weak-pc']) {
      expect(runsOnByJob.get(job), job).toBe('windows-latest')
    }
  })

  it('wires fork-guarded repo-variable overrides with GitHub-hosted defaults on runner-agnostic heavy jobs', () => {
    const expected: Record<string, { variable: string; fallback: string }> = {
      'static-checks': { variable: 'CI_UBUNTU_RUNNER', fallback: 'ubuntu-latest' },
      'quality-ubuntu-test': { variable: 'CI_UBUNTU_RUNNER', fallback: 'ubuntu-latest' },
      security: { variable: 'CI_UBUNTU_RUNNER', fallback: 'ubuntu-latest' },
      'quality-windows-test': { variable: 'CI_WINDOWS_RUNNER', fallback: 'windows-latest' },
      'build-windows-appx': { variable: 'CI_WINDOWS_RUNNER', fallback: 'windows-latest' },
      'quality-macos-test': { variable: 'CI_MACOS_RUNNER', fallback: 'macos-latest' },
      native: { variable: 'CI_MACOS_RUNNER', fallback: 'macos-latest' },
      'build-macos': { variable: 'CI_MACOS_RUNNER', fallback: 'macos-latest' }
    }
    for (const [job, spec] of Object.entries(expected)) {
      const expectedRunsOn = `\${{ ${TRUSTED_EVENT_GUARD} && vars.${spec.variable} || '${spec.fallback}' }}`
      expect(runsOnByJob.get(job), job).toBe(expectedRunsOn)
    }
    expect(runsOnByJob.size).toBe(Object.keys(expected).length + 8)
  })

  it('never allows untrusted or fork events to evaluate a custom runner variable anywhere in build.yml', () => {
    const varLines = BUILD_YML.split(/\r?\n/).filter((line) => line.includes('vars.CI_') && line.includes('_RUNNER'))
    expect(varLines.length).toBeGreaterThan(0)
    for (const line of varLines) {
      if (line.trimStart().startsWith('#')) continue
      expect(line).toContain(TRUSTED_EVENT_GUARD)
    }
  })

  it('keeps signed release.yml workflows explicitly pinned without runner variable overrides', () => {
    expect(RELEASE_YML).not.toMatch(/vars\.CI_[A-Z]+_RUNNER/)
  })
})
