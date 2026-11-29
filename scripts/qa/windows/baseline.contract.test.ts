import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const SCRIPT = 'scripts/qa/windows/baseline.ps1'

// The four harness-driving cases spawn the real PowerShell 7 `pwsh` against baseline.ps1. Every hosted CI
// runner (windows, ubuntu, macos) ships pwsh, so there they always run and a missing pwsh fails them loudly.
// An owner or agent Mac without PowerShell cannot execute the script at all (spawnSync returns status null),
// so only off-CI hosts skip them; scripts/check-skipped-tests.mjs declares and counts exactly these four.
const hostedCi = process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true'
const pwshAvailable = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { timeout: 30_000 }).status === 0
const skipWithoutPwsh = !hostedCi && !pwshAvailable

interface Row {
  id: string
  state?: string
  status: string
  unblock?: string
}

describe('M2-0415 Windows 1.9.6 baseline harness', () => {
  it.skipIf(skipWithoutPwsh)(
    'plan mode lists measured census rows and reports every external row BLOCKED_EXTERNAL with an unblock step',
    () => {
      const out = mkdtempSync(join(tmpdir(), 'm2-0415-baseline-'))
      try {
        const result = spawnSync('pwsh', ['-NoProfile', '-File', SCRIPT, '-OutDir', out, '-PlanOnly'], {
          encoding: 'utf8',
          timeout: 60_000
        })
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
        expect(result.stdout).toContain('managed-edr-overhead: BLOCKED_EXTERNAL')

        const report = JSON.parse(readFileSync(join(out, 'baseline.json'), 'utf8')) as {
          rows: Row[]
          planOnly: boolean
        }
        expect(report.planOnly).toBe(true)
        const byId = new Map(report.rows.map((row) => [row.id, row]))
        expect(byId.get('census-cold-start')?.status).toBe('SUPPORTED_NOT_RUN')
        expect(byId.get('census-settled-idle')?.status).toBe('SUPPORTED_NOT_RUN')
        expect(byId.get('st-1-w-onedrive-placeholders-network-off')?.status).toBe('BLOCKED_EXTERNAL')
        expect(byId.get('hk-w-end-task-owned-sidecars')?.status).toBe('BLOCKED_EXTERNAL')
        expect(byId.get('managed-foreground-watcher-cost')?.status).toBe('BLOCKED_EXTERNAL')
        expect(byId.get('managed-edr-interaction')?.status).toBe('BLOCKED_EXTERNAL')
        for (const state of ['first-inference', 'active-transcription', 'post-meeting', 'post-recovery']) {
          expect(byId.get(`census-${state}`)?.status).toBe('BLOCKED_EXTERNAL')
        }
        expect(report.rows.filter((row) => row.id.startsWith('managed-')).length).toBeGreaterThanOrEqual(4)
        for (const row of report.rows.filter((r) => r.status === 'BLOCKED_EXTERNAL')) {
          expect(row.unblock?.length ?? 0).toBeGreaterThan(20)
        }
      } finally {
        rmSync(out, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(skipWithoutPwsh)('records the artifact sha and release-note handoff without private program paths', () => {
    const out = mkdtempSync(join(tmpdir(), 'm2-0195-baseline-'))
    try {
      const sha = 'a'.repeat(64)
      const result = spawnSync('pwsh', ['-NoProfile', '-File', SCRIPT, '-OutDir', out, '-PlanOnly', '-Artifact', sha], {
        encoding: 'utf8',
        timeout: 60_000
      })
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      const environment = JSON.parse(readFileSync(join(out, 'environment.json'), 'utf8')) as {
        ticket: string
        artifact_sha256: string
        host: { label: string }
      }
      expect(environment).toMatchObject({
        ticket: 'M2-0195',
        artifact_sha256: sha,
        host: { label: 'windows-latest' }
      })
      const handoff = readFileSync(join(out, 'M2-0195.lead-action.md'), 'utf8')
      expect(handoff).toContain('LEAD_ACTION:')
      expect(handoff).toContain('1.9.7 release notes')
      expect(handoff).toContain('ticket or explicit residual')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it.skipIf(skipWithoutPwsh)('refuses to measure without an app path', () => {
    const out = mkdtempSync(join(tmpdir(), 'm2-0415-baseline-'))
    try {
      const result = spawnSync('pwsh', ['-NoProfile', '-File', SCRIPT, '-OutDir', out], {
        encoding: 'utf8',
        timeout: 60_000
      })
      expect(result.status).not.toBe(0)
      expect(`${result.stdout}${result.stderr}`).toContain('-App is required')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it.skipIf(skipWithoutPwsh)('refuses to measure without a representative profile manifest', () => {
    const out = mkdtempSync(join(tmpdir(), 'm2-0415-baseline-'))
    const blank = mkdtempSync(join(tmpdir(), 'm2-0415-blank-profile-'))
    const env = { ...process.env }
    delete env.METIS_QA_PROFILE
    try {
      const missing = spawnSync('pwsh', ['-NoProfile', '-File', SCRIPT, '-OutDir', out, '-App', 'Metis.exe'], {
        encoding: 'utf8',
        env,
        timeout: 60_000
      })
      expect(missing.status).not.toBe(0)
      expect(`${missing.stdout}${missing.stderr}`).toContain('-QaProfile or METIS_QA_PROFILE is required')

      const empty = spawnSync(
        'pwsh',
        ['-NoProfile', '-File', SCRIPT, '-OutDir', out, '-App', 'Metis.exe', '-QaProfile', blank],
        { encoding: 'utf8', env, timeout: 60_000 }
      )
      expect(empty.status).not.toBe(0)
      expect(`${empty.stdout}${empty.stderr}`).toContain('resource-census-profile.json is missing')
    } finally {
      rmSync(out, { recursive: true, force: true })
      rmSync(blank, { recursive: true, force: true })
    }
  })
})
