import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')
const workflow = readFileSync(join(root, '.github', 'workflows', 'win-insertion-e2e.yml'), 'utf8').replace(
  /\r\n/g,
  '\n'
)
const driver = readFileSync(join(root, 'scripts', 'qa', 'win-insertion-e2e.ps1'), 'utf8').replace(/\r\n/g, '\n')

describe('G24 real desktop Windows insertion E2E', () => {
  it('registers dispatch, branch push and source-change pull request triggers', () => {
    expect(workflow).toContain('workflow_dispatch:')
    expect(workflow).toContain("- 'codex/metis-2.12-**'")
    expect(workflow).toContain('pull_request:')

    const ts = ['t', 's'].join('')
    const paths = [
      join('resources', 'win-ax', '**'),
      join('src', 'main', `win-ax-helper.${ts}`),
      join('src', 'main', 'features', 'dictation', 'dictation-insert-win*'),
      join('scripts', 'qa', 'win-insertion-e2e*'),
      join('scripts', 'ci', `win-insertion-e2e.contract.test.${ts}`),
      join('.github', 'workflows', 'win-insertion-e2e.yml')
    ].map((path) => path.replace(/\\/g, '/'))
    for (const path of paths) expect(workflow).toContain(`'${path}'`)
  })

  it('runs the driver on windows-latest with a bounded timeout and read-only permissions', () => {
    expect(workflow).toContain('runs-on: windows-latest')
    expect(workflow).toContain('timeout-minutes: 20')
    expect(workflow).toContain('shell: powershell')
    expect(workflow).toMatch(/permissions:\n {2}contents: read\n/)
    expect(workflow).toContain('./scripts/qa/win-insertion-e2e.ps1 -OutDir')
    expect(workflow).toContain('actions/upload-artifact@')
    expect(workflow).toContain('if: always()')
    expect(workflow).toContain('name: win-insertion-e2e-${{ github.run_id }}-${{ github.run_attempt }}')
  })

  it('uses no credentials or Node/npm setup', () => {
    expect(workflow).not.toMatch(/secrets\.|GH_TOKEN|github\.token/i)
    expect(workflow).not.toMatch(/\bnpm\b|\bnode\b|\bnpx\b/i)
  })

  it('records all checklist case ids in the driver', () => {
    for (const caseId of ['C1', 'C1b', 'C1c', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9']) {
      expect(driver, `missing ${caseId}`).toContain(`-CaseId '${caseId}'`)
    }
    expect(driver).toContain('differentWindowUnchanged')
    expect(driver).toContain('NOT_RUN_')
  })

  it('invokes the shipped helper with STDIN request JSON and emits content-free receipts', () => {
    expect(driver).toContain(
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File resources\\win-ax\\metis-win-ax.ps1 '
    )
    expect(driver).toContain('allowPaste = $false')
    expect(driver).toContain('ax-focus-snapshot')
    expect(driver).toContain('ax-insert')
    expect(driver).toContain('receipts.jsonl')
    expect(driver).toContain('textLength')
    expect(driver).not.toContain('Write-Output $stdout')
    expect(driver).toContain('[switch]$DryRun')
    expect(driver).toContain('plannedCaseIds')
  })
})
