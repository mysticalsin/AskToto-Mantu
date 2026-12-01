/**
 * rm-legacy: the self-hosted license server, the SwiftUI app, the launch film, the hidden
 * Settings license section, and the license phone-home timer are gone. QA boot hooks stay in
 * source and are compiled out of a non-QA bundle. Operator seat licences stay.
 *
 * Frozen onboarding still calls licenseActivate and reads licenseGateEnabled, so those client
 * channels and settings keys stay. This file does not touch onboarding sources.
 */
import { build } from 'esbuild'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '../..')
const ext = ['t', 's'].join('')
const text = (rel: string): string => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const main = (stem: string): string => text(join('src', 'main', `${stem}.${ext}`))
const absent = (rel: string): void => {
  expect(existsSync(join(root, rel)), rel).toBe(false)
}

describe('rm-legacy removed trees', () => {
  it('drops the license server, the SwiftUI app, and the launch film', () => {
    absent('license-server')
    absent('native-app')
    absent('film')
    absent(join('media', 'launch-film'))
    absent(join('scripts', 'film'))
    absent(join('scripts', `build-native-mac.${ext.slice(0, 0)}mjs`))
    absent(join('.github', 'workflows', 'film-toolchain.yml'))
    absent(join('.github', 'workflows', 'metis-native-draft-red.yml'))
  })

  it('drops their CI jobs and the native-app packaging scripts', () => {
    const buildYml = text(join('.github', 'workflows', 'build.yml'))
    const canary = text(join('.github', 'workflows', 'isolation-canary.yml'))
    expect(buildYml).not.toContain('working-directory: license-server')
    expect(buildYml).not.toContain('native-app')
    expect(canary).not.toContain('license-server')
    expect(canary).not.toContain('native-app')
    expect(text(join('scripts', 'ci', 'native-changes.sh'))).not.toContain('native-app/')
    expect(text('package.json')).not.toContain('build:native-mac')
    expect(text('package.json')).not.toContain('package:native-mac:local')
  })

  it('stops describing those trees as current product in the docs a reader opens first', () => {
    for (const rel of ['README.md', 'AGENTS.md', join('docs', 'README.md'), join('docs', 'PLATFORM-MAP.md')]) {
      const body = text(rel)
      expect(body, rel).not.toContain('license-server/')
      expect(body, rel).not.toContain('native-app/')
      expect(body, rel).not.toContain('launch-film')
    }
    const draft = text(join('.specify', 'memory', 'constitution.md'))
    expect(draft).not.toContain('license-server/')
    expect(draft).toContain('meeting-bot/')
  })
})

describe('rm-legacy license phone-home and hidden settings section', () => {
  it('does not start the 12 hour license heartbeat', () => {
    const index = main('index')
    expect(index).not.toMatch(/licenseGateEnabled && getSettings\(\)\.licenseValid\) void heartbeat\(\)/)
    expect(index).not.toMatch(/12 \* 60 \* 60 \* 1000/)
    expect(index).toContain("refreshAndPersistDust('interval')")
    expect(index).not.toMatch(/\bheartbeat,/)
    expect(index).not.toMatch(/void heartbeat\(/)
    expect(main('license')).not.toContain('heartbeat interval in index.ts')
    expect(text(join('docs', 'NETWORK-EGRESS.md'))).not.toContain('Activation, heartbeat')
    expect(text(join('docs', 'asktoto-architecture.md'))).not.toContain('license-gate phone-home checks')
  })

  it('does not render LicenseSection, and Operator licences stay', () => {
    const settings = text(join('src', 'renderer', 'src', 'features', 'settings', `SettingsRoot.${ext}x`))
    expect(settings).not.toContain('LicenseSection')
    expect(settings).not.toContain('LICENSE_UI_ENABLED')
    expect(text(join('src', 'shared', `ipc.${ext}`))).toContain("operatorLicenseActivate: 'operator:licenseActivate'")
  })
})

describe('rm-legacy QA hooks compile out of a non-QA bundle', () => {
  it('arms qa-hooks only inside the QA identity literal', () => {
    const hooks = main('qa-hooks')
    const arm = hooks.indexOf('armQaHostFloorOverride(')
    const gate = hooks.indexOf('if (QA_IDENTITY_BUILD)')
    expect(gate).toBeGreaterThan(-1)
    expect(arm).toBeGreaterThan(gate)
    expect(main('index')).toContain(`from './qa-identity'`)
    expect(main('index')).not.toContain(`from './qa-hooks'`)
    expect(main('index')).toMatch(/^import '\.\/qa-hooks'$/m)
    expect(main('index')).toContain(`from './windows-toast-identity'`)
    const screen = text(join('src', 'main', 'capture-permissions', `screen-permission-runtime.${ext}`))
    expect(screen).toContain(`from '../qa-identity'`)
    expect(screen).not.toContain('qa-hooks')
  })

  it('binds the Act 1 probe and the totoQa preload only for the QA identity', () => {
    const index = main('index')
    const create = index.slice(index.indexOf('function createWindow'), index.indexOf('function resizeTo'))
    const probe = create.indexOf('bindAct1DomProbe(')
    const gate = create.lastIndexOf('if (QA_IDENTITY_BUILD)', probe)
    expect(probe).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(-1)
    const preload = text(join('src', 'preload', `feature-apis.${ext}`))
    const expose = preload.indexOf("exposeInMainWorld('totoQa'")
    expect(preload.indexOf('if (__METIS_QA_IDENTITY__)')).toBeGreaterThan(-1)
    expect(preload.indexOf('if (__METIS_QA_IDENTITY__)')).toBeLessThan(expose)
    const vite = text(`electron.vite.config.${ext}`)
    expect(vite).toContain('qaHookModuleSideEffects')
    expect(vite).toContain('qa-hooks|qa-hk-m|qa-voice-hooks|qa-capture-source|act1-dom-probe')
    expect(vite).toContain('[\\\\/]')
    expect(vite).toContain('QA_IDENTITY ? {} : { treeshake: { moduleSideEffects: qaHookModuleSideEffects } }')
  })

  it('a non-QA bundle of qa-hooks has no HK-M marker and a QA bundle keeps it', async () => {
    const entry = join(root, 'src', 'main', `qa-hooks.${ext}`)
    const bundled = async (qa: boolean): Promise<string> => {
      const result = await build({
        absWorkingDir: root,
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        external: ['electron'],
        define: { __METIS_QA_IDENTITY__: qa ? 'true' : 'false' },
        // Syntax minify is what deletes `if (false)` after the QA literal is substituted.
        // It does not rename identifiers, so the QA bundle still contains the hook names.
        minifySyntax: true,
        logLevel: 'silent'
      })
      return result.outputFiles[0]?.text ?? ''
    }
    const release = await bundled(false)
    const qa = await bundled(true)
    expect(release).not.toContain('METIS_HK_M_SCENARIO')
    expect(release).not.toContain('armQaHostFloorOverride')
    expect(qa).toContain('METIS_HK_M_SCENARIO')
    expect(qa).toContain('armQaHostFloorOverride')
  })
})
