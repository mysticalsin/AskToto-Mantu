import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  computeLayerInputHash,
  isSameScriptPath,
  planCachedBuildLayers,
  resolveElectronViteCommand,
  writeLayerStamps
} from './build-layer-cached.mjs'
import { computeIntelligenceInputHash } from './ensure-intelligence-bundle.mjs'

describe('build-layer-cached per-layer invalidation isolation', () => {
  let root: string
  let stampDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-layer-cache-'))
    stampDir = join(root, 'build', '.layer-cache')
    for (const d of [
      'src/main',
      'src/preload',
      'src/renderer',
      'src/shared',
      'out/main',
      'out/preload',
      'out/renderer'
    ]) {
      mkdirSync(join(root, d), { recursive: true })
    }
    writeFileSync(join(root, 'src/main/index.ts'), "import { IPC } from '../shared/ipc'\nexport const main = IPC\n")
    writeFileSync(join(root, 'src/preload/index.ts'), "import { IPC } from '@shared/ipc'\nexport const preload = IPC\n")
    writeFileSync(join(root, 'src/preload/index.d.ts'), 'export interface Api {}\n')
    writeFileSync(
      join(root, 'src/renderer/App.tsx'),
      "import { IPC } from '@shared/ipc'\nexport const App = () => IPC\n"
    )
    writeFileSync(join(root, 'src/shared/ipc.ts'), 'export const IPC = {}\n')
    for (const out of [
      'out/main/index.js',
      'out/main/parakeet-asr-host.js',
      'out/main/speaker-embedding-host.js',
      'out/main/parakeet-extract-host.js',
      'out/main/whisper-asr-host.js',
      'out/main/ocr-frame-host.js',
      'out/main/meeting-speech-worker.js',
      'out/preload/index.js',
      'out/preload/intelligence.js',
      'out/preload/import-decoder.js',
      'out/preload/permission-helper.js',
      'out/preload/confirm-window.js',
      'out/preload/dictation-hud.js',
      'out/preload/coach.js',
      'out/renderer/index.html'
    ]) {
      writeFileSync(join(root, out), 'built\n')
    }
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('invalidates ONLY the edited layer and ignores test-only edits', () => {
    const initial = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(initial.dirty).toEqual(['main', 'preload', 'renderer'])
    writeLayerStamps(initial.dirty, initial.hashes, stampDir)

    // Repeat with no changes -> 0 dirty layers!
    const clean = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(clean.dirty).toEqual([])
    expect(clean.cached).toEqual(['main', 'preload', 'renderer'])

    // Adding/editing a unit test file or test helper invalidates ZERO build layers!
    writeFileSync(join(root, 'src/main/feature.test.ts'), 'expect(1).toBe(1)\n')
    writeFileSync(join(root, 'src/renderer/App.test.tsx'), 'expect(1).toBe(1)\n')
    mkdirSync(join(root, 'src/renderer/test-helpers'), { recursive: true })
    writeFileSync(join(root, 'src/renderer/test-helpers/fake.ts'), 'export const fake = 1\n')
    expect(planCachedBuildLayers({ rootDir: root, stampDir, env: {} }).dirty).toEqual([])

    // Editing src/main/** invalidates ONLY main (preload and renderer stay cached!)
    writeFileSync(
      join(root, 'src/main/index.ts'),
      "import { IPC } from '../shared/ipc'\nexport const main = [IPC, 2]\n"
    )
    const mainOnly = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(mainOnly.dirty).toEqual(['main'])
    expect(mainOnly.cached).toEqual(['preload', 'renderer'])
    writeLayerStamps(mainOnly.dirty, mainOnly.hashes, stampDir)

    // Editing src/renderer/** invalidates ONLY renderer (main and preload stay cached!)
    writeFileSync(
      join(root, 'src/renderer/App.tsx'),
      "import { IPC } from '@shared/ipc'\nexport const App = () => [IPC, 'v2']\n"
    )
    const rendererOnly = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(rendererOnly.dirty).toEqual(['renderer'])
    expect(rendererOnly.cached).toEqual(['main', 'preload'])

    // Changing METIS_QA_IDENTITY invalidates main & preload, NOT renderer.
    writeLayerStamps(rendererOnly.dirty, rendererOnly.hashes, stampDir)
    const qaEnv = planCachedBuildLayers({
      rootDir: root,
      stampDir,
      env: { METIS_QA_IDENTITY: '1' }
    })
    expect(qaEnv.dirty).toEqual(['main', 'preload'])
    expect(qaEnv.cached).toEqual(['renderer'])

    // Editing src/shared/** invalidates all 3 layers safely.
    const hBefore = computeLayerInputHash('renderer', root, {})
    writeFileSync(join(root, 'src/shared/ipc.ts'), 'export const IPC = { v: 2 }\n')
    expect(computeLayerInputHash('renderer', root, {})).not.toBe(hBefore)
  })

  it('ignores package.json script edits and intelligence test/doc edits while invalidating on real dep edits', () => {
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ version: '2.20.0', scripts: { a: '1' }, dependencies: { zod: '4.0.0' } })
    )
    const p1 = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    writeLayerStamps(p1.dirty, p1.hashes, stampDir)

    // Script-only edit in package.json invalidates ZERO build layers.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ version: '2.20.0', scripts: { a: '2', extra: '3' }, dependencies: { zod: '4.0.0' } })
    )
    expect(planCachedBuildLayers({ rootDir: root, stampDir, env: {} }).dirty).toEqual([])

    // Dependency bump invalidates affected layers.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ version: '2.20.0', scripts: { a: '2' }, dependencies: { zod: '4.1.0' } })
    )
    expect(planCachedBuildLayers({ rootDir: root, stampDir, env: {} }).dirty).toEqual(['main', 'preload', 'renderer'])

    // Intelligence hash ignores test & markdown edits, invalidates on src edits.
    const intel = join(root, 'intelligence')
    mkdirSync(join(intel, 'src'), { recursive: true })
    writeFileSync(join(intel, 'src', 'App.tsx'), 'export const App = () => 1\n')
    writeFileSync(
      join(intel, 'package.json'),
      JSON.stringify({ version: '1.0.0', scripts: { t: '1' }, dependencies: {} })
    )
    const ih1 = computeIntelligenceInputHash(intel)
    writeFileSync(join(intel, 'src', 'App.test.tsx'), 'expect(1).toBe(1)\n')
    writeFileSync(join(intel, 'src', 'NOTES.md'), '# docs\n')
    writeFileSync(
      join(intel, 'package.json'),
      JSON.stringify({ version: '1.0.0', scripts: { t: '2' }, dependencies: {} })
    )
    expect(computeIntelligenceInputHash(intel)).toBe(ih1)
    writeFileSync(join(intel, 'src', 'App.tsx'), 'export const App = () => 2\n')
    expect(computeIntelligenceInputHash(intel)).not.toBe(ih1)
  })

  it('invokes electron-vite directly via node with shell:false on Windows and matches win32 casing in isSameScriptPath', () => {
    const evBin = join(root, 'node_modules', 'electron-vite', 'bin')
    mkdirSync(evBin, { recursive: true })
    const jsEntry = join(evBin, 'electron-vite.js')
    writeFileSync(jsEntry, '// stub\n')

    const winCmd = resolveElectronViteCommand(root, 'win32', 'C:\\Program Files\\nodejs\\node.exe')
    expect(winCmd.command).toBe('C:\\Program Files\\nodejs\\node.exe')
    expect(winCmd.args).toEqual([jsEntry, 'build'])
    expect(winCmd.shell).toBe(false)

    const macCmd = resolveElectronViteCommand(root, 'darwin', '/usr/local/bin/node')
    expect(macCmd.shell).toBe(false)
    expect(macCmd.args).toEqual([jsEntry, 'build'])

    const scriptFile = join(root, 'scripts', 'build-layer-cached.mjs')
    mkdirSync(join(root, 'scripts'), { recursive: true })
    writeFileSync(scriptFile, '// stub\n')
    const url = `file://${scriptFile}`
    expect(isSameScriptPath(scriptFile.toUpperCase(), url, 'win32')).toBe(true)
    expect(isSameScriptPath(scriptFile, url, 'darwin')).toBe(true)
  })

  it('keeps Three.js and CSS imports separated from cold-boot vendor chunks in electron.vite.config.ts', async () => {
    const { readFileSync } = await import('node:fs')
    const cfg = readFileSync(join(__dirname, '..', 'electron.vite.config.ts'), 'utf8')
    expect(cfg).toContain('/\\.css(?:$|\\?)/.test(id)')
    expect(cfg).toContain("return 'vendor-three'")
    expect(cfg).toContain("return 'vendor-orbs'")
    expect(cfg).not.toContain('(three|thinking-orbs)')
  })

  it('invalidates ONLY main when METIS_SSO_* build env vars change', () => {
    const initial = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    writeLayerStamps(initial.dirty, initial.hashes, stampDir)

    for (const key of ['METIS_SSO_CLIENT_ID', 'METIS_SSO_TENANT_ID', 'METIS_SSO_ALLOWED_DOMAIN']) {
      const next = planCachedBuildLayers({
        rootDir: root,
        stampDir,
        env: { [key]: 'entra-value-1' }
      })
      expect(next.dirty, `${key} should invalidate main only`).toEqual(['main'])
      expect(next.cached, `${key} should keep preload and renderer cached`).toEqual(['preload', 'renderer'])
    }
  })

  it('invalidates zero layers when editing a dev-only dependency like vitest in package.json and package-lock.json', () => {
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        version: '2.21.0',
        dependencies: { zod: '4.6.6', openai: '6.45.0' },
        devDependencies: {
          vitest: '4.1.11',
          '@vitest/coverage-v8': '4.1.11',
          playwright: '1.61.1',
          react: '18.3.1',
          vite: '7.3.7'
        }
      })
    )
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'fixture', version: '2.21.0' },
          'node_modules/vitest': { version: '4.1.11', integrity: 'sha512-v1' },
          'node_modules/zod': { version: '4.6.6', integrity: 'sha512-z1' },
          'node_modules/openai': { version: '6.45.0', integrity: 'sha512-o1' },
          'node_modules/react': { version: '18.3.1', integrity: 'sha512-r1' },
          'node_modules/vite': { version: '7.3.7', integrity: 'sha512-vi1' }
        }
      })
    )
    const initial = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    writeLayerStamps(initial.dirty, initial.hashes, stampDir)

    // Bumping vitest / @vitest/* / playwright in both package.json and package-lock.json invalidates 0 layers.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        version: '2.21.0',
        dependencies: { zod: '4.6.6', openai: '6.45.0' },
        devDependencies: {
          vitest: '4.2.0',
          '@vitest/coverage-v8': '4.2.0',
          playwright: '1.62.0',
          react: '18.3.1',
          vite: '7.3.7'
        }
      })
    )
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'fixture', version: '2.21.0' },
          'node_modules/vitest': { version: '4.2.0', integrity: 'sha512-v2' },
          'node_modules/zod': { version: '4.6.6', integrity: 'sha512-z1' },
          'node_modules/openai': { version: '6.45.0', integrity: 'sha512-o1' },
          'node_modules/react': { version: '18.3.1', integrity: 'sha512-r1' },
          'node_modules/vite': { version: '7.3.7', integrity: 'sha512-vi1' }
        }
      })
    )
    const afterDevBump = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(afterDevBump.dirty).toEqual([])
    expect(afterDevBump.cached).toEqual(['main', 'preload', 'renderer'])

    // Bumping a main-only dependency (openai) invalidates ONLY main.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        version: '2.21.0',
        dependencies: { zod: '4.6.6', openai: '6.46.0' },
        devDependencies: {
          vitest: '4.2.0',
          '@vitest/coverage-v8': '4.2.0',
          playwright: '1.62.0',
          react: '18.3.1',
          vite: '7.3.7'
        }
      })
    )
    const afterMainDepBump = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(afterMainDepBump.dirty).toEqual(['main'])
    expect(afterMainDepBump.cached).toEqual(['preload', 'renderer'])
  })

  it('invalidates ONLY main when editing a main-only src/shared file (including transitive imports)', () => {
    writeFileSync(join(root, 'src/shared/main-only-leaf.ts'), 'export const leaf = 1\n')
    writeFileSync(
      join(root, 'src/shared/main-only.ts'),
      "import { leaf } from './main-only-leaf'\nexport const mainShared = leaf\n"
    )
    writeFileSync(join(root, 'src/shared/renderer-only.ts'), 'export const rendererShared = 1\n')
    writeFileSync(
      join(root, 'src/main/index.ts'),
      "import { IPC } from '../shared/ipc'\nimport { mainShared } from '@shared/main-only'\nexport const main = [IPC, mainShared]\n"
    )
    writeFileSync(
      join(root, 'src/renderer/App.tsx'),
      "import { IPC } from '@shared/ipc'\nimport { rendererShared } from '../shared/renderer-only'\nexport const App = () => [IPC, rendererShared]\n"
    )

    const initial = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    writeLayerStamps(initial.dirty, initial.hashes, stampDir)

    // Editing a main-only shared file invalidates ONLY main.
    writeFileSync(join(root, 'src/shared/main-only-leaf.ts'), 'export const leaf = 2\n')
    const afterMainShared = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(afterMainShared.dirty).toEqual(['main'])
    expect(afterMainShared.cached).toEqual(['preload', 'renderer'])
    writeLayerStamps(afterMainShared.dirty, afterMainShared.hashes, stampDir)

    // Editing a renderer-only shared file invalidates ONLY renderer.
    writeFileSync(join(root, 'src/shared/renderer-only.ts'), 'export const rendererShared = 2\n')
    const afterRendererShared = planCachedBuildLayers({ rootDir: root, stampDir, env: {} })
    expect(afterRendererShared.dirty).toEqual(['renderer'])
    expect(afterRendererShared.cached).toEqual(['main', 'preload'])
  })
})
