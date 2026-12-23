import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkNoCloudflareKey } from './check-no-cloudflare-key.mjs'
import { formatStep, leanReleasePlan } from './lib/lean-release-plan.mjs'
import { formatCommand, releasePlans } from './release/orchestrate.mjs'

/**
 * The app has no Cloudflare AI provider, so no build may carry a key bundle for it. A bundle left behind
 * by an earlier build (in the checkout or in a reused output directory) must stop the release.
 */

const REPO = join(__dirname, '..')
const GUARD = 'check-no-cloudflare-key.mjs'
const REMOVED = /(embed-cloudflare-key|check-embedded-cloudflare-key|check-cloudflare-key-valid)\.mjs/
const roots: string[] = []

function tree(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'metis-no-cf-key-'))
  roots.push(root)
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), file.endsWith('.gitkeep') ? '' : '{}')
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('the release refuses a leftover Cloudflare key bundle', () => {
  it('passes with no bundle folder, or one holding only its old placeholder', () => {
    expect(checkNoCloudflareKey({ root: tree([]) }).ok).toBe(true)
    expect(checkNoCloudflareKey({ root: tree(['build/cloudflare-embed/.gitkeep']) }).ok).toBe(true)
  })

  it.each(['key.json', 'key.json.pending-deploy'])('fails on build/cloudflare-embed/%s', (name) => {
    const result = checkNoCloudflareKey({ root: tree([`build/cloudflare-embed/${name}`]) })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(name)
    expect(result.message).toMatch(/delete/i)
  })

  it.each([
    'mac-universal/Metis.app/Contents/Resources/cloudflare-embed/key.json',
    'win-unpacked/resources/cloudflare-embed/key.json'
  ])('fails on a packaged bundle at %s', (packaged) => {
    const outputDir = tree([packaged])
    const result = checkNoCloudflareKey({ root: tree([]), outputDir })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('key.json')
    expect(spawnSync(process.execPath, [join(__dirname, GUARD), outputDir]).status).toBe(1)
  })

  it('runs before packaging and on the package in every release chain', () => {
    const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    const lean = (target: 'mac' | 'win') =>
      leanReleasePlan({ target, arch: 'x64', hostArch: 'x64' }).steps.map(formatStep).join(' && ')
    const chains: Array<[string, string]> = [
      ['dist', scripts.dist],
      ['dist:local', scripts['dist:local']],
      ['dist:win', scripts['dist:win']],
      ['dist:win:appx', scripts['dist:win:appx']],
      ['dist:qa-identity', scripts['dist:qa-identity']],
      ['release mac', releasePlans.mac.map(formatCommand).join(' && ')],
      ['release win', releasePlans.win.map(formatCommand).join(' && ')],
      ['lean mac', lean('mac')],
      ['lean win', lean('win')]
    ]
    for (const [name, chain] of chains) {
      expect(chain, name).not.toMatch(REMOVED)
      const pack = chain.indexOf('electron-builder')
      expect(chain.indexOf(GUARD), `${name}: before packaging`).toBeGreaterThan(-1)
      expect(chain.indexOf(GUARD), `${name}: before packaging`).toBeLessThan(pack)
      expect(chain.lastIndexOf(GUARD), `${name}: on the package`).toBeGreaterThan(pack)
    }
    for (const target of ['mas', 'win-store'] as const) {
      const chain = releasePlans[target].map(formatCommand).join(' && ')
      expect(chain.indexOf(GUARD), target).toBeGreaterThan(-1)
      expect(chain.indexOf(GUARD), target).toBeLessThan(chain.indexOf('electron-builder'))
    }
  })

  it('packages no Cloudflare key folder', () => {
    for (const file of [
      'electron-builder.yml',
      'scripts/prepare-lean-package-stage.mjs',
      'scripts/check-lean-package.mjs',
      'scripts/lib/lean-package-stage.mjs'
    ]) {
      expect(readFileSync(join(REPO, file), 'utf8'), file).not.toContain('cloudflare-embed')
    }
  })
})
