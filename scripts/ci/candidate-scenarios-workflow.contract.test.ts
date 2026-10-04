import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RUNNER_LABELS, SCENARIOS, resolveScenario } from '../qa/candidate-scenarios.mjs'
import { LAUNCH_MIN_MS, worstCaseRunMs } from '../qa/ex-suite.mjs'
import { RUN_BUDGET_MS } from '../qa/ledger-rollout.mjs'
import { VARIANTS } from '../qa/provenance.mjs'
import { findUnpinnedUses } from './check-workflow-pins.mjs'

const root = join(__dirname, '..', '..')
const read = (name: string) => readFileSync(join(root, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n')
const workflow = read('candidate-scenarios.yml')
const lines = workflow.split('\n')

/** The lines of a block that starts at `header` and ends at the next line indented `indent` or less. */
function block(from: string[], header: string, indent: number): string[] {
  const start = from.findIndex((line) => line === header)
  expect(start, `block not found: ${header.trim()}`).toBeGreaterThan(-1)
  const body: string[] = []
  for (const line of from.slice(start + 1)) {
    if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break
    body.push(line)
  }
  return body
}

/** Top-level keys of the jobs: block, in order. */
function jobNames(): string[] {
  return block(lines, 'jobs:', 0)
    .map((line) => line.match(/^ {2}([A-Za-z0-9_-]+):$/)?.[1])
    .filter((name): name is string => Boolean(name))
}

const job = (name: string) => block(lines, `  ${name}:`, 2)

/** A job's steps: each one the text from its `- ` line to the next. */
function steps(name: string): string[] {
  const result: string[] = []
  for (const line of block(job(name), '    steps:', 4)) {
    if (/^ {6}- /.test(line)) result.push(line)
    else if (result.length) result[result.length - 1] += `\n${line}`
  }
  return result
}

const stepIndex = (all: string[], fragment: string) => {
  const index = all.findIndex((step) => step.includes(fragment))
  expect(index, `step not found: ${fragment}`).toBeGreaterThan(-1)
  return index
}

describe('candidate-scenarios.yml', () => {
  it('self-registers on pull requests and dispatches by hand with the candidate run, a scenario choice and one sha256 per platform', () => {
    const on = block(lines, 'on:', 0).filter((line) => /^ {2}\S/.test(line))
    expect(on).toEqual(['  pull_request:', '  workflow_dispatch:'])
    expect(block(lines, '  pull_request:', 2)).toEqual(['    paths:', '      - .github/workflows/candidate-scenarios.yml'])
    const inputs = block(lines, '    inputs:', 4)
    expect(inputs.filter((line) => /^ {6}\S/.test(line)).map((line) => line.trim())).toEqual([
      'candidate_run:',
      'scenario:',
      'mac_sha256:',
      'win_sha256:'
    ])
    expect(block(inputs, '      candidate_run:', 6)).toContain('        required: true')
    expect(workflow).toContain("'Candidate scenarios (registration)'")
    expect(workflow).toContain("format('Candidate scenario {0} on {1}', inputs.scenario, inputs.candidate_run)")
  })

  it('offers exactly the registry scenarios as choices', () => {
    const scenario = block(block(lines, '    inputs:', 4), '      scenario:', 6)
    expect(scenario).toContain('        type: choice')
    const options = block(scenario, '        options:', 8).map((line) => line.trim().replace(/^- /, ''))
    expect(options).toEqual(Object.keys(SCENARIOS))
    expect(options).toContain('renderer-kill')
  })

  it('reads contents and actions only, uses no secrets, and pins every action by full SHA', () => {
    expect(block(lines, 'permissions:', 0).filter((line) => line.trim())).toEqual(['  contents: read', '  actions: read'])
    expect(lines.filter((line) => /^\s+permissions:/.test(line))).toEqual([])
    expect(workflow).not.toContain('secrets.')
    expect(findUnpinnedUses(workflow)).toEqual([])
    expect(workflow).not.toMatch(/npm run (dist|build|release)/)
  })

  it('guards on this repository and main, and refuses any run that is not a qa-candidate.yml dispatch on main', () => {
    const guard = job('guard')
    const repositoryGuard = "if: github.event_name == 'workflow_dispatch' && github.repository == 'mysticalsin/AskToto-Mantu' && github.ref == 'refs/heads/main'"
    expect(guard).toContain(`    ${repositoryGuard}`)
    expect(read('qa-candidate.yml')).toContain("github.repository == 'mysticalsin/AskToto-Mantu'")
    // qa-candidate.yml builds on main and release/1.9.x only; this lane stays narrower and takes main candidates only.
    const qaCandidate = read('qa-candidate.yml')
    const refGuard = qaCandidate.slice(qaCandidate.indexOf('case "$GITHUB_REF" in'), qaCandidate.indexOf('esac'))
    const refArms = refGuard.split('\n').map((line) => line.trim()).filter((line) => /^[^\s]+\)/.test(line))
    expect(refArms).toEqual(['refs/heads/main|refs/heads/release/1.9.x) ;;', '*)'])
    expect(refGuard.slice(refGuard.indexOf('*)'))).toMatch(/echo "::error::[^\n]*"\s+exit 1 ;;/)
    expect(guard).toContain('    runs-on: ubuntu-latest')
    const guardSteps = steps('guard')
    expect(guardSteps[stepIndex(guardSteps, 'candidate-scenarios.mjs resolve')]).toContain('>> "$GITHUB_OUTPUT"')
    const runGuard = guardSteps[stepIndex(guardSteps, 'candidate-scenarios.mjs guard')]
    expect(runGuard).toContain('gh api "repos/$GITHUB_REPOSITORY/actions/runs/$CANDIDATE_RUN"')
    expect(runGuard).toContain('node scripts/qa/candidate-scenarios.mjs guard candidate-run.json "$CANDIDATE_RUN"')
  })

  it('has one job per registry platform, on its hosted runner, gated by the guard', () => {
    const platforms = [...new Set(Object.values(SCENARIOS).flatMap((scenario) => Object.keys(scenario.platforms)))]
    expect(jobNames()).toEqual(['guard', ...platforms])
    for (const platform of platforms) {
      const body = job(platform)
      expect(body).toContain('    needs: guard')
      expect(body).toContain(`    if: github.event_name == 'workflow_dispatch' && needs.guard.outputs.${platform} == 'true'`)
      expect(body).toContain(`    runs-on: ${RUNNER_LABELS[platform as keyof typeof RUNNER_LABELS]}`)
      expect(block(job('guard'), '    outputs:', 4).join('\n')).toContain(`${platform}_sha256: \${{ steps.resolve.outputs.${platform}_sha256 }}`)
      expect(block(job('guard'), '    outputs:', 4).join('\n')).toContain(`${platform}_timeout_minutes: \${{ steps.resolve.outputs.${platform}_timeout_minutes }}`)
      expect(block(job('guard'), '    outputs:', 4).join('\n')).toContain(
        `${platform}_step_timeout_minutes: \${{ steps.resolve.outputs.${platform}_step_timeout_minutes }}`
      )
    }
  })

  it('installs the verified candidate bytes selected by sha256 into a fresh directory before the scenario', () => {
    const mac = steps('mac')
    const order = [
      'Record the job start time',
      '--name candidate-provenance',
      'node scripts/qa/provenance.mjs verify provenance/provenance.json assets "$VARIANT"',
      'jq -r .run.id provenance/provenance.json',
      'candidate-scenarios.mjs installer-kind --scenario "$SCENARIO" --platform mac',
      'node scripts/qa/candidate-installer.mjs assets "$INSTALLER_SHA256" "$selector"',
      'codesign --verify --deep --strict',
      'echo "path=$app" >> "$GITHUB_OUTPUT"',
      'candidate-scenarios.mjs profile',
      'candidate-scenarios.mjs run'
    ].map((fragment) => stepIndex(mac, fragment))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    const install = mac[stepIndex(mac, 'codesign')]
    expect(install).toContain('id: install')
    expect(install).toContain('target="candidate-install"')
    expect(install).toContain('rm -rf "$target"')
    expect(install).toContain('mkdir "$target"')
    expect(install).toContain('volume="$RUNNER_TEMP/candidate-volume"')
    expect(install).toContain('hdiutil attach')
    expect(install).toContain('ditto -x -k "$INSTALLER" "$target"')
    expect(install).toContain('echo "app=$app" >> "$GITHUB_OUTPUT"')
    expect(mac[stepIndex(mac, '--name "$ARTIFACT"')]).toContain('gh run download "$CANDIDATE_RUN"')
    expect(job('mac')).toContain('      ARTIFACT: ${{ needs.guard.outputs.mac_artifact }}')
    expect(job('mac')).toContain('    timeout-minutes: ${{ fromJSON(needs.guard.outputs.mac_timeout_minutes) }}')
    const selector = mac[stepIndex(mac, 'node scripts/qa/candidate-installer.mjs assets "$INSTALLER_SHA256" "$selector"')]
    expect(selector).toContain('candidate-scenarios.mjs installer-kind --scenario "$SCENARIO" --platform mac')
    const run = mac[stepIndex(mac, 'candidate-scenarios.mjs run')]
    expect(run).toContain('timeout-minutes: ${{ fromJSON(needs.guard.outputs.mac_step_timeout_minutes) }}')
    expect(run).toContain('INSTALLER: ${{ steps.installer.outputs.path }}')
    expect(run).toContain('APP: ${{ steps.install.outputs.app }}')
    expect(run).toContain('--app "$APP"')
  })

  it('can install every macOS installer a registry scenario may select: the promotable DMG and the QA zip', () => {
    const install = steps('mac').find((step) => step.includes('codesign --verify')) ?? ''
    const kinds = new Set(
      Object.values(SCENARIOS).flatMap((scenario) => {
        const mac = (scenario.platforms as Record<string, { variant: string }>).mac
        return mac ? VARIANTS[mac.variant as keyof typeof VARIANTS].assets('1.0.0').map((asset) => asset.slice(asset.lastIndexOf('.'))) : []
      })
    )
    expect([...kinds].sort()).toEqual(['.dmg', '.zip'])
    for (const kind of kinds) expect(install).toContain(`*${kind})`)
    // hdiutil attach -mountpoint needs an existing directory: the DMG arm creates it before attaching.
    const dmgArm = install.slice(install.indexOf('*.dmg)'), install.indexOf('*.zip)'))
    expect(dmgArm).toContain('mkdir -p "$volume"')
    expect(dmgArm.indexOf('mkdir -p "$volume"')).toBeLessThan(dmgArm.indexOf('hdiutil attach'))
    expect(dmgArm).toContain('-mountpoint "$volume"')
    expect(workflow).toContain('-f scenario=renderer-kill -f mac_sha256=<Metis DMG sha256 from SHA256SUMS.txt>')
  })

  it('verifies both ledger-rollout artifacts before installing or launching either app', () => {
    const mac = steps('mac')
    const candidate = stepIndex(mac, 'node scripts/qa/provenance.mjs verify')
    const rollback = stepIndex(mac, 'Download and verify the ledger rollback release')
    const candidateInstall = stepIndex(mac, 'Install into a fresh directory and verify the signature')
    const rollbackInstall = stepIndex(mac, 'Install the verified rollback into its own fresh directory')
    const run = stepIndex(mac, 'candidate-scenarios.mjs run')
    expect([candidate, rollback, candidateInstall, rollbackInstall, run]).toEqual(
      [candidate, rollback, candidateInstall, rollbackInstall, run].sort((a, b) => a - b)
    )
    expect(mac[candidate]).toContain('node scripts/qa/verify-sha256sums.mjs assets provenance/SHA256SUMS.txt')
    expect(mac[rollback]).toContain("if: inputs.scenario == 'ledger-rollout'")
    expect(mac[rollback]).toContain('GH_TOKEN: ${{ github.token }}')
    expect(mac[rollback]).toContain('gh release download "$ROLLBACK_TAG" --repo "$ROLLBACK_REPOSITORY"')
    expect(mac[rollback]).toContain("--pattern 'Metis-*.dmg' --dir rollback-assets")
    expect(mac[rollback]).toContain("--pattern 'SHA256SUMS*' --dir rollback-sums")
    expect(mac[rollback]).toContain('node scripts/qa/verify-sha256sums.mjs rollback-assets "${sums[0]}"')
    expect(mac[rollback]).toContain('[ "${#sums[@]}" -eq 1 ]')
    expect(mac[rollback]).toContain('[ "${#installers[@]}" -eq 1 ]')
    expect(mac[rollback].indexOf('verify-sha256sums.mjs')).toBeLessThan(mac[rollback].indexOf('shasum -a 256'))
    expect(mac[rollback]).not.toContain('continue-on-error')
    expect(mac[rollback]).not.toContain('secrets.')
    expect(mac[rollback]).not.toContain('hdiutil attach')
    const source = stepIndex(mac, 'Bind the candidate to the reviewed ledger selector source')
    expect(source).toBeGreaterThan(candidate)
    expect(source).toBeLessThan(candidateInstall)
    expect(source).toBeLessThan(rollbackInstall)
    expect(mac[source]).toContain("if: inputs.scenario == 'ledger-rollout'")
    expect(mac[source]).toContain('GH_TOKEN: ${{ github.token }}')
    expect(mac[source]).toContain('source_commit=$(node scripts/qa/candidate-scenarios.mjs ledger-selector-source)')
    // Queue merges squash owner commits, so source byte identity survives without owner-SHA ancestry.
    expect(mac[source]).not.toContain('compare/')
    expect(mac[source]).toContain('contents/src/main/infra/storage/ingest-ledger.ts?ref=$candidate_commit')
    expect(mac[source]).toContain('node scripts/qa/candidate-scenarios.mjs verify-ledger-selector-source selector-source/ingest-ledger.ts')
    expect(mac[source]).not.toContain('continue-on-error')
    const env = block(job('mac'), '    env:', 4).join('\n')
    expect(env).toContain('ROLLBACK_REPOSITORY: ${{ needs.guard.outputs.mac_rollback_repository }}')
    expect(env).toContain('ROLLBACK_TAG: ${{ needs.guard.outputs.mac_rollback_tag }}')
    expect(env).toContain('ROLLBACK_VERSION: ${{ needs.guard.outputs.mac_rollback_version }}')
    expect(mac[candidateInstall]).toContain('target="$RUNNER_TEMP/ledger-candidate-install"')
    expect(mac[rollbackInstall]).toContain('target="$RUNNER_TEMP/ledger-rollback-install"')
    expect(mac[rollbackInstall]).toContain('codesign --verify --deep --strict "$app"')
    expect(mac[rollbackInstall]).not.toContain('continue-on-error')
    expect(mac[run]).toContain('ROLLBACK_APP: ${{ steps.rollback-install.outputs.app }}')
    expect(mac[run]).toContain('ROLLBACK_INSTALLER: ${{ steps.rollback.outputs.path }}')
    expect(mac[run]).toContain('ROLLBACK_SHA256: ${{ steps.rollback.outputs.sha256 }}')
    expect(mac[run]).toContain('--rollback-app "$ROLLBACK_APP" --rollback-installer "$ROLLBACK_INSTALLER" --rollback-sha256 "$ROLLBACK_SHA256"')
    expect(workflow).toContain('-f scenario=ledger-rollout -f mac_sha256=<T1 DMG sha256>')
    expect(workflow).toContain('LEAD_ACTION M2-0561')
    expect(steps('win').join('\n')).not.toContain('rollback-')
  })

  it('allows the four bounded rollout launches, clean quit and upload within the job timeout', () => {
    const plan = resolveScenario({ scenario: 'ledger-rollout', sha256: { mac: 'a'.repeat(64) } })
    expect(plan.mac.stepTimeoutMinutes * 60_000).toBeGreaterThanOrEqual(RUN_BUDGET_MS)
    expect(plan.mac.timeoutMinutes).toBeGreaterThan(plan.mac.stepTimeoutMinutes)
  })

  it('authorises System Events GUI scripting from the registry after the install and before the scenario', () => {
    const mac = steps('mac')
    const grant = stepIndex(mac, 'candidate-scenarios.mjs grant-gui')
    expect(mac[grant]).toContain('node scripts/qa/candidate-scenarios.mjs grant-gui --scenario "$SCENARIO" --platform mac')
    expect(mac[grant]).not.toContain('continue-on-error')
    expect(mac[grant]).not.toMatch(/^\s+if:/m)
    expect(grant).toBeGreaterThan(stepIndex(mac, 'codesign --verify'))
    expect(grant).toBeLessThan(stepIndex(mac, 'candidate-scenarios.mjs run'))
    expect((SCENARIOS['renderer-kill'].platforms.mac as { guiScripting?: boolean }).guiScripting).toBe(true)
  })

  it('sets an upload-safe idle-soak deadline before running each hosted scenario job', () => {
    const mac = steps('mac')
    const win = steps('win')
    const jobStart = mac[0]
    expect(jobStart).toContain('name: Record the job start time')
    expect(jobStart).toContain('id: job-start')
    expect(jobStart).toContain('date +%s')
    const deadline = mac[stepIndex(mac, 'Set the soak deadline')]
    expect(deadline).toContain('id: soak-deadline')
    expect(deadline).toContain('JOB_STARTED_AT_MS: ${{ steps.job-start.outputs.epoch_ms }}')
    expect(deadline).toContain('MAC_TIMEOUT_MINUTES: ${{ needs.guard.outputs.mac_timeout_minutes }}')
    expect(deadline).toContain("import { jobSafeDeadlineEpochMs } from './scripts/qa/soak/idle-soak.mjs'")
    expect(deadline).toContain('jobSafeDeadlineEpochMs({')
    expect(deadline).toContain('jobStartedAtMs: Number(process.env.JOB_STARTED_AT_MS)')
    expect(deadline).toContain('timeoutMinutes: Number(process.env.MAC_TIMEOUT_MINUTES)')
    const run = mac[stepIndex(mac, 'candidate-scenarios.mjs run')]
    expect(run).toContain('SOAK_DEADLINE_EPOCH_MS: ${{ steps.soak-deadline.outputs.epoch_ms }}')
    expect(stepIndex(mac, 'Record the job start time')).toBe(0)
    expect(stepIndex(mac, 'Set the soak deadline')).toBeLessThan(stepIndex(mac, 'candidate-scenarios.mjs run'))

    expect(win[0]).toContain('name: Record the job start time')
    const winDeadline = win[stepIndex(win, 'Set the soak deadline')]
    expect(winDeadline).toContain('WIN_TIMEOUT_MINUTES: ${{ needs.guard.outputs.win_timeout_minutes }}')
    expect(winDeadline).toContain("import { jobSafeDeadlineEpochMs } from './scripts/qa/soak/idle-soak.mjs'")
    expect(winDeadline).toContain('timeoutMinutes: Number(process.env.WIN_TIMEOUT_MINUTES)')
    expect(win[stepIndex(win, 'candidate-scenarios.mjs run')]).toContain('SOAK_DEADLINE_EPOCH_MS: ${{ steps.soak-deadline.outputs.epoch_ms }}')
    expect(stepIndex(win, 'Record the job start time')).toBe(0)
    expect(stepIndex(win, 'Set the soak deadline')).toBeLessThan(stepIndex(win, 'candidate-scenarios.mjs run'))
  })

  it('gives ex-suite a scenario step and job timeout that cover its 3 launches of at least 130 s plus boot, quit and the control', () => {
    const plan = resolveScenario({ scenario: 'ex-suite', sha256: { mac: 'a'.repeat(64) } })
    const stepMs = plan.mac.stepTimeoutMinutes * 60_000
    const jobMs = plan.mac.timeoutMinutes * 60_000
    expect(SCENARIOS['ex-suite'].platforms.mac.args({ app: 'Metis.app', report: 'r.json' })).toContain('3')
    expect(worstCaseRunMs(3)).toBeGreaterThanOrEqual(3 * LAUNCH_MIN_MS)
    expect(stepMs).toBeGreaterThanOrEqual(worstCaseRunMs(3))
    expect(jobMs).toBeGreaterThan(stepMs)
  })

  it('uploads the lane artifact on every run and fails only after the upload', () => {
    const mac = steps('mac')
    const scenario = mac[stepIndex(mac, 'candidate-scenarios.mjs run')]
    expect(scenario).toContain('id: scenario')
    expect(scenario).toContain('continue-on-error: true')
    const scan = mac[stepIndex(mac, 'candidate-scenarios.mjs scan')]
    expect(scan).toContain('id: scan')
    expect(scan).toContain('if: always()')
    expect(scan).toContain('continue-on-error: true')
    expect(scan).toContain('--account "$(id -un)"')

    const upload = stepIndex(mac, 'actions/upload-artifact@')
    expect(mac[upload]).toContain('if: always()')
    expect(mac[upload]).toContain('name: candidate-scenario-${{ inputs.scenario }}-mac')
    expect(mac[upload]).toContain('path: candidate-scenario/')
    expect(job('mac')).toContain('      OUT: candidate-scenario')

    expect(stepIndex(mac, 'candidate-scenarios.mjs scan')).toBeGreaterThan(stepIndex(mac, 'candidate-scenarios.mjs run'))
    expect(upload).toBeGreaterThan(stepIndex(mac, 'candidate-scenarios.mjs scan'))
    expect(mac).toHaveLength(upload + 2)
    const verdict = mac[upload + 1]
    expect(verdict).toContain("if: always() && (steps.scenario.outcome != 'success' || steps.scan.outcome != 'success')")
    expect(verdict).toContain('exit 1')
  })

  it('offers idle-soak and sidecar-boot-reaper from the registry', () => {
    const options = block(block(block(lines, '    inputs:', 4), '      scenario:', 6), '        options:', 8).map((line) => line.trim())
    expect(options).toContain('- idle-soak')
    expect(options).toContain('- sidecar-boot-reaper')
    expect(Object.keys(SCENARIOS['idle-soak'].platforms)).toEqual(['mac', 'win'])
    expect(Object.keys(SCENARIOS['sidecar-boot-reaper'].platforms)).toEqual(['mac', 'win'])
    expect(job('win')).toContain('    runs-on: windows-latest')
  })

  it('keeps per-scenario timeouts in the registry and gives idle-soak long hosted jobs', () => {
    expect(SCENARIOS['idle-soak'].platforms.mac.timeoutMinutes).toBe(355)
    expect(SCENARIOS['idle-soak'].platforms.mac.stepTimeoutMinutes).toBe(340)
    expect(SCENARIOS['idle-soak'].platforms.win.timeoutMinutes).toBe(355)
    expect(SCENARIOS['idle-soak'].platforms.win.stepTimeoutMinutes).toBe(340)
    expect(job('win')).toContain('    timeout-minutes: ${{ fromJSON(needs.guard.outputs.win_timeout_minutes) }}')
    const win = steps('win')
    expect(win[stepIndex(win, 'candidate-scenarios.mjs run')]).toContain(
      'timeout-minutes: ${{ fromJSON(needs.guard.outputs.win_step_timeout_minutes) }}'
    )
  })

  it('offers packaged-lifecycle, which runs on both hosted platform jobs', () => {
    const options = block(block(block(lines, '    inputs:', 4), '      scenario:', 6), '        options:', 8).map((line) => line.trim())
    expect(options).toContain('- packaged-lifecycle')
    expect(Object.keys(SCENARIOS['packaged-lifecycle'].platforms)).toEqual(['mac', 'win'])
    expect(job('mac')).toContain('    runs-on: macos-latest')
    expect(job('win')).toContain('    runs-on: windows-latest')
  })

  it('hands the installed app to the scenario on macOS, after the signature check', () => {
    const mac = steps('mac')
    const install = mac[stepIndex(mac, 'codesign --verify --deep --strict')]
    expect(install).toContain('        id: install')
    expect(install).toContain('echo "app=$app" >> "$GITHUB_OUTPUT"')
    expect(install.indexOf('echo "app=$app"')).toBeGreaterThan(install.indexOf('codesign --verify --deep --strict'))
    const scenario = mac[stepIndex(mac, 'candidate-scenarios.mjs run')]
    expect(scenario).toContain('          APP: ${{ steps.install.outputs.app }}')
    expect(scenario).toContain('--app "$APP"')
  })

  it('installs the verified Setup selected by win_sha256 silently into a fresh directory before the scenario on Windows', () => {
    const win = steps('win')
    const order = [
      '--name candidate-provenance',
      'node scripts/qa/provenance.mjs verify provenance/provenance.json assets "$VARIANT"',
      "require('./provenance/provenance.json').run.id",
      'candidate-scenarios.mjs installer-kind --scenario "$SCENARIO" --platform win',
      'node scripts/qa/candidate-installer.mjs assets "$INSTALLER_SHA256" "$selector"',
      "'/S', \"/D=$target\"",
      'candidate-scenarios.mjs profile --scenario "$SCENARIO" --platform win',
      'candidate-scenarios.mjs run'
    ].map((fragment) => stepIndex(win, fragment))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(job('win')).toContain('      INSTALLER_SHA256: ${{ needs.guard.outputs.win_sha256 }}')
    expect(job('win')).toContain('      ARTIFACT: ${{ needs.guard.outputs.win_artifact }}')
    expect(win[stepIndex(win, '--name "$ARTIFACT"')]).toContain('gh run download "$CANDIDATE_RUN"')

    const install = win[stepIndex(win, "'/S', \"/D=$target\"")]
    expect(install).toContain('id: install')
    expect(install).toContain('shell: pwsh')
    expect(install).toContain("$target = Join-Path $env:RUNNER_TEMP 'candidate-install'")
    expect(install).toContain('New-Item -ItemType Directory -Path $target')
    expect(install).toContain('-Wait -PassThru')
    expect(install).toContain('if ($install.ExitCode -ne 0)')
    expect(install).toContain("$app = Join-Path $target 'Metis.exe'")
    expect(install).toContain('Add-Content -Path $env:GITHUB_OUTPUT -Value "app=$app"')

    const scenario = win[stepIndex(win, 'candidate-scenarios.mjs run')]
    expect(scenario).toContain('--platform win')
    expect(scenario).toContain('APP: ${{ steps.install.outputs.app }}')
    expect(scenario).toContain('--app "$APP"')
  })

  it('uploads the Windows lane artifact on every run and fails only after the upload', () => {
    const win = steps('win')
    const scenario = win[stepIndex(win, 'candidate-scenarios.mjs run')]
    expect(scenario).toContain('id: scenario')
    expect(scenario).toContain('continue-on-error: true')
    const scan = win[stepIndex(win, 'candidate-scenarios.mjs scan')]
    expect(scan).toContain('id: scan')
    expect(scan).toContain('if: always()')
    expect(scan).toContain('continue-on-error: true')

    const upload = stepIndex(win, 'actions/upload-artifact@')
    expect(win[upload]).toContain('if: always()')
    expect(win[upload]).toContain('name: candidate-scenario-${{ inputs.scenario }}-win')
    expect(win[upload]).toContain('path: candidate-scenario/')
    expect(job('win')).toContain('      OUT: candidate-scenario')
    expect(stepIndex(win, 'candidate-scenarios.mjs scan')).toBeGreaterThan(stepIndex(win, 'candidate-scenarios.mjs run'))
    expect(upload).toBeGreaterThan(stepIndex(win, 'candidate-scenarios.mjs scan'))
    expect(win).toHaveLength(upload + 2)
    expect(win[upload + 1]).toContain("if: always() && (steps.scenario.outcome != 'success' || steps.scan.outcome != 'success')")
  })
})
