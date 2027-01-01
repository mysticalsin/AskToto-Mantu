import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { formatStep, leanReleasePlan } from './lib/lean-release-plan.mjs'
import { signedPayloadPaths } from './lib/package-inventory.mjs'
import { formatCommand, releasePlans } from './release/orchestrate.mjs'

const root = join(__dirname, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  description: string
  version: string
  scripts: Record<string, string>
  devDependencies: Record<string, string>
  engines: { node: string }
}

const releaseCommands = (target: keyof typeof releasePlans): string[] => releasePlans[target].map(formatCommand)

describe('installer branding', () => {
  it('uses a customer-facing Métis file description without internal migration notes', () => {
    expect(pkg.description).toBe('Métis - AI desktop overlay assistant')
  })

  it('uses an accented Windows display name while keeping executable paths ASCII', () => {
    const overlay = readFileSync(join(root, 'electron-builder.win.yml'), 'utf8')
    expect(overlay).toContain('extends: ./electron-builder.yml')
    expect(overlay).toContain('productName: Métis')
    expect(overlay).toContain('executableName: Metis')
    expect(overlay).toContain('!node_modules/sherpa-onnx-darwin-*{,/**/*}')
    expect(overlay).toContain('!node_modules/sherpa-onnx-linux-*{,/**/*}')
    expect(overlay).toContain('!node_modules/@img/sharp-linux-*{,/**/*}')

    for (const script of ['dist:win', 'dist:win:appx']) {
      expect(pkg.scripts[script]).toContain('--config electron-builder.win.yml')
    }
    expect(releaseCommands('win').join('\n')).toContain('--config electron-builder.win.yml')
    expect(releaseCommands('win-store').join('\n')).toContain('--config electron-builder.win.yml')
    const installerBuilder = readFileSync(join(root, 'scripts', 'build-installers.mjs'), 'utf8')
    expect(installerBuilder).toMatch(/'--config',\s*'electron-builder\.win\.yml'/)
  })
})

describe('deterministic packaging toolchain', () => {
  it('pins the audited Electron build stack exactly', () => {
    expect(pkg.devDependencies['@electron/asar']).toBe('3.4.1')
    expect(pkg.devDependencies.electron).toBe('43.10.1')
    expect(pkg.devDependencies['electron-builder']).toBe('26.15.3')
    expect(pkg.devDependencies['electron-vite']).toBe('5.0.0')
    // 7.3.8 patches GHSA-p4f5-76q4-ffq7 (critical: dev server remote code execution), which fails the CI audit.
    expect(pkg.devDependencies.vite).toBe('7.3.8')
  })

  it('uses the maintained Electron extractor rather than the vulnerable legacy package', () => {
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { dependencies?: Record<string, string> }>
    }
    const electron = lock.packages['node_modules/electron']
    expect(electron.dependencies?.['@electron-internal/extract-zip']).toBeDefined()
    expect(electron.dependencies?.['extract-zip']).toBeUndefined()
    expect(lock.packages['node_modules/extract-zip']).toBeUndefined()
  })

  it('uses the same supported Node LTS patch across local development and CI', () => {
    const expected = '22.22.3'
    expect(pkg.engines.node).toBe(expected)
    expect(readFileSync(join(root, '.nvmrc'), 'utf8').trim()).toBe(expected)
    expect(readFileSync(join(root, '.node-version'), 'utf8').trim()).toBe(expected)
    for (const workflow of ['build.yml', 'release.yml', 'unsigned-release-candidate.yml']) {
      const source = readFileSync(join(root, '.github', 'workflows', workflow), 'utf8')
      const pins = [...source.matchAll(/node-version:\s*([\d.]+)/g)].map((match) => match[1])
      expect(pins.length).toBeGreaterThan(0)
      expect(new Set(pins)).toEqual(new Set([expected]))
    }
  })

  it('pins the official Electron checksums needed by offline Mac and Windows builds', () => {
    const builderConfig = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    const electron = JSON.parse(readFileSync(join(root, 'node_modules/electron/package.json'), 'utf8')) as {
      version: string
    }
    const officialChecksums = JSON.parse(
      readFileSync(join(root, 'node_modules/electron/checksums.json'), 'utf8')
    ) as Record<string, string>

    for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
      const file = `electron-v${electron.version}-${target}.zip`
      expect(builderConfig).toContain(`${file}: ${officialChecksums[file]}`)
    }
  })

  it('does not package Dust client server dependencies that Métis never imports', () => {
    const builderConfig = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    expect(pkg.scripts.postinstall).toBe(
      'node scripts/prune-dust-bundle.mjs && node scripts/ensure-electron-runtime.mjs'
    )
    for (const dependency of ['@modelcontextprotocol/sdk', 'express-rate-limit', 'ip-address']) {
      expect(builderConfig).toContain(`!node_modules/@dust-tt/client/node_modules/${dependency}{,/**/*}`)
    }
  })

  it('checks the exact host runtime before compiling bytecode or launching the app', () => {
    const gate = 'node scripts/ensure-electron-runtime.mjs --check-only && '
    for (const script of ['prebuild', 'dev', 'preview', 'start']) {
      expect(pkg.scripts[script].startsWith(gate), script).toBe(true)
    }
  })

  it('uses electron-vite 5 configuration instead of its deprecated plugin shims', () => {
    const viteConfig = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(viteConfig).not.toContain('externalizeDepsPlugin')
    expect(viteConfig).not.toContain('bytecodePlugin')
    expect(viteConfig).toContain("externalizeDeps: { exclude: ['zod'] }")
  })

  // MQA-240 (the DOA itself; MQA-207 is the missing mac launch gate that let it through).
  // This used to assert a bare `bytecode: true`. That assertion encoded a bug: a V8 code
  // cache is per-architecture, so the single out/main/index.jsc baked into a --universal package is
  // loadable by only ONE of its two slices. The Intel slice died on launch with
  // "Invalid or incompatible cached data (cachedDataRejected)", reported from a real 1.6.0 DMG.
  it('MQA-207: main-process bytecode follows the snapshot policy, and universal still forces it off', () => {
    const viteConfig = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(viteConfig).toContain("const MAC_UNIVERSAL = process.env.ASKTOTO_MAC_UNIVERSAL === '1'")
    expect(viteConfig).toContain('mainProcessBytecodeEnabled')
    expect(viteConfig).toContain('bytecode: MAIN_BYTECODE')
    // Electron 43 must not hard-code bytecode on. The policy module is the switch.
    expect(viteConfig).not.toContain('bytecode: !MAC_UNIVERSAL')
    expect(viteConfig).not.toContain('bytecode: true')
  })

  it('MQA-207: every --universal mac chain disables bytecode, and no single-arch chain does', () => {
    const scripts = pkg.scripts as Record<string, string>
    const universal = Object.entries(scripts).filter(([, v]) => v.includes('--universal'))
    expect(universal.length).toBeGreaterThanOrEqual(3)
    for (const [name, body] of universal) {
      expect(body, `${name} builds --universal so it must disable bytecode`).toContain(
        'ASKTOTO_MAC_UNIVERSAL=1 npm run build'
      )
    }
    for (const [name, body] of Object.entries(scripts)) {
      if (body.includes('ASKTOTO_MAC_UNIVERSAL')) {
        expect(body, `${name} sets the universal flag but does not build --universal`).toContain('--universal')
      }
    }
    const macRelease = releaseCommands('mac').join('\n')
    expect(macRelease).toContain('ASKTOTO_MAC_UNIVERSAL=1')
    expect(macRelease).toContain('electron-builder --mac --universal')
  })

  it('MQA-207: single-architecture Windows chains do not set the universal flag', () => {
    const scripts = pkg.scripts as Record<string, string>
    for (const name of ['dist:win', 'dist:win:appx']) {
      if (scripts[name]) expect(scripts[name]).not.toContain('ASKTOTO_MAC_UNIVERSAL')
    }
  })
})

describe('direct release signing gates', () => {
  it('the release pre-flight requires the platform it checks', () => {
    for (const args of [[], ['linux']]) {
      const result = spawnSync(process.execPath, [join(__dirname, 'check-version-parity.mjs'), ...args], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH || '',
          GITHUB_REF_NAME: `v${pkg.version}`
        }
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('<mac|win>')
    }
  })

  it('the release pre-flight checks the tag for each platform and skips the feed without a token', () => {
    for (const platform of ['mac', 'win']) {
      const result = spawnSync(process.execPath, [join(__dirname, 'check-version-parity.mjs'), platform], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH || '',
          GITHUB_REF_NAME: `v${pkg.version}`
        }
      })
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('Skipping the release-feed check')
    }
  })

  it('tests the tagged source on Windows as well as Linux before packaging', () => {
    const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')
    const sourceGate = workflow.slice(workflow.indexOf('  release-quality:'), workflow.indexOf('  release-macos:'))
    expect(sourceGate).toContain('os: [ubuntu-latest, windows-latest]')
    expect(sourceGate).toContain('fail-fast: false')
    expect(sourceGate).toContain('npm test')
    expect(sourceGate).toContain("runner.os == 'Linux' && '--with-deps'")
  })

  it('keeps shared Cloudflare provider credentials out of the standard public installers', () => {
    const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')
    expect(workflow).not.toContain('METIS_CLOUDFLARE_API_TOKEN:')
    expect(workflow).not.toContain('METIS_CLOUDFLARE_ACCOUNT_ID:')
    expect(workflow).not.toContain('METIS_EMBED_CLOUDFLARE_KEY:')
  })

  it('requires an explicit expected Windows signer identity', () => {
    const result = spawnSync(process.execPath, [join(__dirname, 'check-release-secrets.mjs'), 'win'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH || '',
        GH_TOKEN: 'test-token',
        WIN_CSC_LINK: 'test-certificate',
        WIN_CSC_KEY_PASSWORD: 'test-password'
      }
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('WIN_CSC_EXPECTED_SUBJECT')
  })

  it('verifies produced signatures in both direct release commands', () => {
    expect(releaseCommands('mac').join('\n')).toContain('scripts/verify-signing.mjs --require-notarized')
    expect(releaseCommands('win').join('\n')).toContain('scripts/verify-signing.mjs')
  })

  it('Windows public release packaging requests only the updating NSIS installer', () => {
    const commands = releaseCommands('win').join('\n')
    expect(commands).toContain('electron-builder --config electron-builder.win.yml --win nsis --x64 --publish never')
    expect(commands).not.toContain('electron-builder --config electron-builder.win.yml --win --x64')
  })

  it('refuses macOS release when Developer ID or notarization inputs are missing, including in CI', () => {
    for (const env of [
      { GH_TOKEN: 'test-token' },
      { GH_TOKEN: 'test-token', GITHUB_ACTIONS: 'true' },
      { GH_TOKEN: 'test-token', ASKTOTO_ALLOW_ADHOC_MAC: '1' },
      { GH_TOKEN: 'test-token', GITHUB_ACTIONS: 'true', ASKTOTO_ALLOW_ADHOC_MAC: '1' }
    ]) {
      const result = spawnSync(process.execPath, [join(__dirname, 'check-release-secrets.mjs'), 'mac'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH || '', ...env }
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('CSC_LINK')
      expect(result.stderr).toContain('APPLE_TEAM_ID')
    }
  })

  it('accepts a complete macOS Developer ID and notarization configuration', () => {
    const result = spawnSync(process.execPath, [join(__dirname, 'check-release-secrets.mjs'), 'mac'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH || '',
        GH_TOKEN: 'test-token',
        CSC_LINK: 'test-certificate',
        CSC_KEY_PASSWORD: 'test-password',
        APPLE_ID: 'release@example.test',
        APPLE_APP_SPECIFIC_PASSWORD: 'test-app-password',
        APPLE_TEAM_ID: 'TESTTEAM01'
      }
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('OK - mac')
  })

  it('release.yml publishes only notarized Electron macOS artifacts and excludes the unsigned native ZIP', () => {
    const workflow = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')
    const macGate = workflow.slice(workflow.indexOf('  release-macos:'), workflow.indexOf('  release-windows:'))
    expect(macGate).toContain('node scripts/check-release-secrets.mjs mac')
    expect(macGate).toContain('node scripts/verify-signing.mjs --require-notarized')
    expect(macGate).not.toContain('ASKTOTO_ALLOW_ADHOC_MAC')
    expect(macGate).not.toContain('ASKTOTO_ADHOC_SIGN')
    expect(macGate).not.toContain('CSC_IDENTITY_AUTO_DISCOVERY')
    expect(macGate).not.toMatch(/-c\.mac\.identity=null/)
    expect(macGate).not.toMatch(/ADHOC|not Gatekeeper-notarized/)
    const verifier = readFileSync(join(root, 'scripts', 'verify-signing.mjs'), 'utf8')
    expect(verifier).toMatch(/const REQUIRE_NOTARIZED = process\.argv\.includes\(['"]--require-notarized['"]\)/)
    expect(verifier).not.toContain('ASKTOTO_ALLOW_ADHOC_MAC')
    expect(workflow).not.toContain('release-macos-native:')
    const winGate = workflow.slice(workflow.indexOf('release-windows:'))
    expect(winGate).toContain('refusing to publish an unsigned Windows release')
    expect(winGate).toContain('WIN_CSC_EXPECTED_SUBJECT')
  })
})

describe('embedded-credential placeholder gate (M2-0056)', () => {
  it('wires check-provisioned-secrets into every release chain that runs check-release-secrets, before electron-builder', () => {
    const releaseChains = Object.entries(releasePlans)
    expect(releaseChains.length).toBeGreaterThanOrEqual(4)
    for (const [name, steps] of releaseChains) {
      const body = steps.map(formatCommand).join('\n')
      expect(body, `${name} must gate on check-provisioned-secrets.mjs --profile release`).toContain(
        'scripts/check-provisioned-secrets.mjs --profile release'
      )
      const secretsIndex = body.indexOf('check-release-secrets.mjs')
      const provisionedIndex = body.indexOf('check-provisioned-secrets.mjs')
      const builderIndex = body.indexOf('electron-builder')
      expect(secretsIndex, `${name}: check-release-secrets must run before check-provisioned-secrets`).toBeLessThan(
        provisionedIndex
      )
      expect(provisionedIndex, `${name}: check-provisioned-secrets must run before electron-builder`).toBeLessThan(
        builderIndex
      )
    }
  })
})

describe('the small Windows program (native/win-helper)', () => {
  const BUILD = 'scripts/build-win-helper.mjs'
  const lean = (target: 'mac' | 'win') =>
    leanReleasePlan({ target, arch: 'x64', hostArch: 'x64' }).steps.map(formatStep).join(' && ')

  it('is built before the packaging on every route that makes a Windows package', () => {
    const chains = [
      // npm runs predist:win before dist:win.
      `${pkg.scripts['predist:win']} && ${pkg.scripts['dist:win']}`,
      pkg.scripts['dist:win:appx'],
      releaseCommands('win').join(' && '),
      releaseCommands('win-store').join(' && '),
      lean('win')
    ]
    for (const chain of chains) {
      expect(chain.indexOf(BUILD), chain).toBeGreaterThan(-1)
      expect(chain.indexOf(BUILD), chain).toBeLessThan(chain.indexOf('electron-builder '))
    }
  })

  it('is packaged and checked on Windows and named nowhere in a Mac package', () => {
    const read = (path: string) => readFileSync(join(root, path), 'utf8')
    const builder = read('electron-builder.yml')
    const macBlock = builder.slice(builder.indexOf('\nmac:'), builder.indexOf('\nwin:'))
    expect(builder.slice(builder.indexOf('\nwin:'))).toContain('from: resources/win-helper')
    expect(macBlock).not.toContain('win-helper')
    expect(signedPayloadPaths('win32', 'x64')).toContain('win-helper/metis-win-helper.exe')
    expect(signedPayloadPaths('darwin', 'arm64').join()).not.toContain('win-helper')
    expect(read('scripts/check-packaged-runtime.mjs')).toContain('metis-win-helper.exe')
    expect(read('scripts/check-lean-package.mjs')).toContain('win-helper/metis-win-helper.exe')
    for (const chain of [
      releaseCommands('mac').join(),
      releaseCommands('mas').join(),
      lean('mac'),
      pkg.scripts.predist
    ]) {
      expect(chain).not.toContain('win-helper')
    }
  })
})

describe('unsigned lean customer set (2.22.0)', () => {
  const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const workflow = readFileSync(join(root, '.github', 'workflows', 'unsigned-release-candidate.yml'), 'utf8')
  const checkRelease = readFileSync(join(root, 'scripts', 'check-release.mjs'), 'utf8')
  const provenance = readFileSync(join(root, 'scripts', 'qa', 'provenance.mjs'), 'utf8')

  it('lets electron-builder derive MSI UpgradeCode from appId and keeps MSI out of the full-profile win.target', () => {
    expect(builder).toMatch(/^appId: com\.mantu\.asktoto$/m)
    expect(builder).not.toMatch(/^ {2}upgradeCode:/m)
    const winBlock = builder.slice(builder.indexOf('\nwin:'), builder.indexOf('\nnsis:'))
    expect(winBlock).toContain('- nsis')
    expect(winBlock).toContain('- portable')
    expect(winBlock).not.toContain('msi')
  })

  it('asks lean Windows packaging for NSIS, MSI and Portable while signed release stays NSIS-only', () => {
    const winPlan = leanReleasePlan({ target: 'win', arch: 'x64', hostArch: 'x64' }).steps.map(formatStep).join('\n')
    expect(winPlan).toContain('--win nsis msi portable')
    const signed = releaseCommands('win').join('\n')
    expect(signed).toContain('electron-builder --config electron-builder.win.yml --win nsis --x64 --publish never')
    expect(signed).not.toMatch(/--win nsis msi/)
  })

  it('sizes .msi with the other customer installers at the GitHub 2 GiB gate', () => {
    expect(checkRelease).toContain('/\\.(dmg|zip|exe|msi)$/i')
    expect(checkRelease).toContain('/\\.(dmg|zip|exe|msi|blockmap)$/i')
  })

  it('names the MSI next to the Setup EXE on the Windows candidate asset list', () => {
    expect(provenance).toContain('`Metis-Setup-${version}.exe`, `Metis-${version}.msi`')
  })

  it('builds unsigned lean installers, never publishes, and never requests signing secrets', () => {
    expect(workflow).toMatch(/^permissions:\n  contents: read$/m)
    expect(workflow).toContain('node scripts/lean-release.mjs mac arm64')
    expect(workflow).toContain('node scripts/lean-release.mjs win x64')
    expect(workflow).toContain('bash scripts/ci/build-tinyasr-core-target.sh darwin-arm64')
    expect(workflow).toContain('bash scripts/ci/build-tinyasr-core-target.sh win32-x64')
    expect(workflow).toContain('node scripts/release/unsigned-installers.mjs')
    expect(workflow).toContain('node scripts/qa/windows-install-check.mjs')
    expect(workflow).toContain('node scripts/qa/windows-msi-install-check.mjs')
    expect(workflow).toContain('node scripts/check-packaged-launch.mjs')
    expect(workflow).not.toContain('gh release')
    expect(workflow).not.toContain('publish-release.mjs')
    expect(workflow).not.toContain('environment: release')
    expect(workflow).not.toContain('contents: write')
    expect(workflow).not.toContain('continue-on-error')
    expect(workflow).not.toMatch(/\bCSC_LINK\b/)
    expect(workflow).not.toMatch(/\bAPPLE_ID\b/)
    expect(workflow).not.toMatch(/\bWIN_CSC_LINK\b/)
    expect(workflow).toContain("CSC_IDENTITY_AUTO_DISCOVERY: 'false'")
    expect(workflow).toContain("ASKTOTO_DISABLE_CP: '1'")
    expect(workflow).not.toContain('github.event.pull_request.head.sha')
    const pathsBlock = workflow.slice(workflow.indexOf('paths:'), workflow.indexOf('workflow_dispatch:'))
    expect(pathsBlock).not.toContain('src/**')
    expect(pathsBlock).not.toContain('native/**')
    expect(pathsBlock).not.toContain('intelligence/**')
    expect(pathsBlock).not.toContain('package-lock.json')
    expect(pathsBlock).not.toContain('package.json')
  })

  it('uploads the Setup EXE and MSI and refuses a Portable customer artifact', () => {
    expect(workflow).toContain('release/Metis-Setup-*.exe')
    expect(workflow).toContain('release/Metis-*.msi')
    expect(workflow).not.toContain('release/*.exe')
    expect(workflow).toContain('Portable EXE must not reach the unsigned customer set')
  })
})

describe('unsigned promotion (promote-unsigned.yml)', () => {
  const promote = readFileSync(join(root, '.github', 'workflows', 'promote-unsigned.yml'), 'utf8')
  const notes = readFileSync(join(root, 'docs', 'RELEASE-NOTES-2.22.md'), 'utf8')

  it('is dispatch-only on main, behind the release environment, and dry-run by default', () => {
    expect(promote).toContain('workflow_dispatch:')
    expect(promote).not.toMatch(/^  pull_request:/m)
    expect(promote).toContain("github.ref == 'refs/heads/main'")
    expect(promote).toContain('environment: release')
    expect(promote).toMatch(/default: false/)
    expect(promote).toContain('confirm_version:')
    expect(promote).toContain('node scripts/release/promote-unsigned.mjs verify')
    expect(promote).toContain('metis-unsigned-v')
    expect(promote).toContain('--prerelease')
    expect(promote).toContain('--latest=false')
    expect(promote).toContain('--draft')
    expect(promote).toContain('dualReleasePreflightProblems')
    expect(promote).toContain('qualifyingCiRuns')
    expect(promote).toContain('promote-unsigned.mjs observe')
    expect(promote).toContain('promote-unsigned.mjs prove')
    expect(promote).toContain('promote-unsigned.mjs list-ci')
    expect(promote).not.toContain('releases/tags/')
    expect(promote).not.toContain('${SOURCE_TAG:-')
    const promoter = readFileSync(join(root, 'scripts', 'release', 'promote-unsigned.mjs'), 'utf8')
    expect(promoter).toContain('uploadedDigestProblems')
    expect(promoter).toContain("QUALITY_GATE_JOB = 'Quality gate (all platforms)'")
    expect(promote).toContain('name: metis-unsigned-set')
    for (const line of promote.split('\n')) {
      const match = line.match(/^\s+- name:\s*(.*)$/)
      if (match?.[1].includes(':') && !/^['"]/.test(match[1])) {
        throw new Error(`unquoted colon in step name would fail YAML parse: ${match[1]}`)
      }
    }
  })

  it('does not change the signed release.yml gates', () => {
    const signed = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')
    expect(signed).toContain('This workflow never')
    expect(signed).toContain('promote-unsigned.yml')
    expect(signed).not.toContain('promote-candidate.yml')
  })

  it('ships notes that can be published on the feed', () => {
    expect(notes).not.toMatch(/Status:\s*not published/i)
    expect(notes).toMatch(/Gatekeeper/)
    expect(notes).toMatch(/SmartScreen/)
    expect(notes).toMatch(/Open Anyway/)
    expect(notes).toMatch(/Run anyway/)
    expect(notes).not.toMatch(/\]\((?!https?:\/\/|#)[^)]+\)/)
  })
})

describe('Windows provenance assets by profile (F-REL-4)', () => {
  it('requires the MSI only for the lean Windows profile and keeps full-profile NSIS-only staging', async () => {
    const { VARIANTS } = await import('./qa/provenance.mjs')
    expect(VARIANTS.win.assets('2.22.0', 'full')).toEqual(['Metis-Setup-2.22.0.exe'])
    expect(VARIANTS.win.assets('2.22.0')).toEqual(['Metis-Setup-2.22.0.exe'])
    expect(VARIANTS.win.assets('2.22.0', 'lean')).toEqual(['Metis-Setup-2.22.0.exe', 'Metis-2.22.0.msi'])
  })
})
