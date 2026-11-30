import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')
const workflow = readFileSync(join(root, '.github', 'workflows', 'fast-lane.yml'), 'utf8').replace(/\r\n/g, '\n')
const build = readFileSync(join(root, '.github', 'workflows', 'build.yml'), 'utf8').replace(/\r\n/g, '\n')

describe('fast PR lane', () => {
  it('runs related tests on Ubuntu for a pull request and caps that step at 3 minutes', () => {
    expect(workflow).toContain('name: Fast lane\n')
    expect(workflow).toContain('pull_request:\n    branches: [main, master]\n')
    expect(workflow).not.toMatch(/\n  push:/)
    expect(workflow).toContain('runs-on: ubuntu-latest\n')
    expect(workflow).toContain('timeout-minutes: 8\n')
    expect(workflow).toContain('      - name: Related tests\n        timeout-minutes: 3\n')
    expect(workflow).toContain('node scripts/ci/select-fast-lane-files.mjs')
    expect(workflow).toContain('npx vitest related --run --passWithNoTests')
    expect(workflow).toContain('actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0')
    expect(workflow).toContain('actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0')
    expect(workflow).not.toContain('secrets.')
    expect(workflow).not.toContain('macos-latest')
    expect(workflow).not.toContain('windows-latest')
  })

  it('keeps the three-OS matrix for main pushes and CI-path pull requests', () => {
    expect(build).toMatch(/push:\n {4}branches: \[main, master\]\n/)
    expect(build).not.toMatch(/branches:\n {6}- '\*\*'/)
    expect(build).toContain('os: [ubuntu-latest, windows-latest, macos-latest]\n')
    expect(build).toContain("      - '.github/workflows/**'\n")
    expect(build).toContain("      - 'package.json'\n")
    expect(build).toContain("      - 'package-lock.json'\n")
    expect(build).toMatch(/^ {2}workflow_dispatch:$/m)
  })
})
