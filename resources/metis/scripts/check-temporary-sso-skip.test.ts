/**
 * MB-1: customer installer paths must fail while ALLOW_TEMP_SSO_SKIP is on.
 * METIS_INTERNAL_PREVIEW=1 is the only exception, and that build stamps About.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatCommand, releasePlans } from './release/orchestrate.mjs'

const root = join(__dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
const GUARD = 'scripts/check-temporary-sso-skip.mjs'
const INSTALLER_SCRIPTS = [
  'dist',
  'dist:local',
  'dist:lean',
  'dist:win',
  'dist:qa-identity',
  'dist:win:appx',
  'installers',
  'installers:mac',
  'installers:win',
  'installers:all'
] as const

function runGuard(env: Record<string, string | undefined>): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [GUARD], {
    cwd: root,
    env: { ...process.env, METIS_INTERNAL_PREVIEW: '', ...env } as NodeJS.ProcessEnv,
    encoding: 'utf8'
  })
}

describe('installer builds refuse a temporary SSO skip', () => {
  it('runs the skip guard among the pre-packaging guards, before any build step', () => {
    expect(pkg.scripts['dist:lean']).toBe('node scripts/lean-release.mjs')
    const leanSource = readFileSync(join(root, 'scripts/lean-release.mjs'), 'utf8')
    const guardAt = leanSource.indexOf('check-temporary-sso-skip.mjs')
    const planAt = leanSource.indexOf('plan.steps')
    expect(guardAt).toBeGreaterThan(-1)
    expect(guardAt).toBeLessThan(planAt)

    for (const name of INSTALLER_SCRIPTS) {
      if (name === 'dist:lean') continue
      const script = pkg.scripts[name]
      const guard = script.indexOf(GUARD)
      const build = script.search(/npm run build|electron-builder|build-installers/)
      expect(guard, name).toBeGreaterThanOrEqual(0)
      expect(build, name).toBeGreaterThan(guard)
    }

    const buildStep = /npm run build|electron-builder|fetch-llama-server/
    for (const target of Object.keys(releasePlans) as Array<keyof typeof releasePlans>) {
      const commands = releasePlans[target].map((step) => formatCommand(step))
      const guard = commands.findIndex((command) => command.includes(GUARD))
      const build = commands.findIndex((command) => buildStep.test(command))
      expect(guard, target).toBeGreaterThanOrEqual(0)
      expect(build, target).toBeGreaterThan(guard)
    }

    const win = releasePlans.win.map((step) => formatCommand(step))
    expect(win[0]).toContain('scripts/check-build-host.mjs win')
    expect(win[1]).toContain(GUARD)
  })

  it('fails a customer build while Skip is on, and passes only an internal preview that stamps About', () => {
    const blocked = runGuard({})
    expect(blocked.status).toBe(1)
    const preview = runGuard({ METIS_INTERNAL_PREVIEW: '1' })
    expect(preview.status).toBe(0)

    const about = readFileSync(join(root, 'src/renderer/src/features/settings/AboutTab.tsx'), 'utf8')
    const vite = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(about).toContain('Internal preview')
    expect(about).toContain('__METIS_INTERNAL_PREVIEW__')
    expect(vite).toContain('METIS_INTERNAL_PREVIEW')
    expect(vite).toContain('__METIS_INTERNAL_PREVIEW__')
  })
})
