import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FUSE_POLICY,
  FUSE_SENTINEL,
  checkPackagedFuses,
  findFuseBinaries,
  parseFuseWires,
  verifyFuseWires,
  withFuseEnabled
} from './electron-fuses.mjs'
import { leanReleasePlan } from './lean-release-plan.mjs'

const ROOT = join(__dirname, '..', '..')
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), 'utf8').replace(/\r\n/g, '\n')

/** The fuse wire Electron ships: every fuse in its upstream default (RunAsNode, NODE_OPTIONS, inspect ON). */ const DEFAULT_WIRE =
  '10110001'
const HARDENED_WIRE = Object.entries(FUSE_POLICY)
  .sort(([a], [b]) => Number(a) - Number(b))
  .reduce((wire, [index, rule]) => {
    const chars = wire.split('')
    chars[Number(index)] = (rule as { enabled: boolean }).enabled ? '1' : '0'
    return chars.join('')
  }, DEFAULT_WIRE)

function binaryWith(wire: string, version = 1): Buffer {
  return Buffer.concat([
    Buffer.from('MZ-synthetic-prefix'),
    Buffer.from(FUSE_SENTINEL),
    Buffer.from([version, wire.length]),
    Buffer.from(wire),
    Buffer.from('-synthetic-suffix')
  ])
}

const roots: string[] = []
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'metis-fuses-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Electron fuse policy (SEC-T H3)', () => {
  it('fails the stock Electron wire: NODE_OPTIONS and --inspect on, no asar integrity', () => {
    const problems = verifyFuseWires(parseFuseWires(binaryWith(DEFAULT_WIRE)))
    const joined = problems.join('\n')
    expect(joined).toContain('RunAsNode is enabled')
    expect(joined).toContain('EnableNodeOptionsEnvironmentVariable')
    expect(joined).toContain('EnableNodeCliInspectArguments')
    expect(joined).toContain('EnableEmbeddedAsarIntegrityValidation')
    expect(joined).toContain('OnlyLoadAppFromAsar')
    expect(joined).toContain('EnableCookieEncryption')
  })

  it('passes the hardened wire', () => {
    expect(verifyFuseWires(parseFuseWires(binaryWith(HARDENED_WIRE)))).toEqual([])
  })

  it.each([2, 3])('fails when only fuse %i is flipped back on', (index) => {
    const chars = HARDENED_WIRE.split('')
    chars[index] = '1'
    expect(verifyFuseWires(parseFuseWires(binaryWith(chars.join('')))).length).toBe(1)
  })

  it('fails when the asar fuses are turned off again', () => {
    for (const index of [4, 5]) {
      const chars = HARDENED_WIRE.split('')
      chars[index] = '0'
      expect(verifyFuseWires(parseFuseWires(binaryWith(chars.join('')))).length).toBe(1)
    }
  })

  it('fails closed on a missing sentinel, an unknown version and a short wire', () => {
    expect(verifyFuseWires(parseFuseWires(Buffer.from('no fuse wire here'))).join()).toMatch(/sentinel/i)
    expect(verifyFuseWires(parseFuseWires(binaryWith(HARDENED_WIRE, 2))).join()).toMatch(/version/i)
    expect(verifyFuseWires(parseFuseWires(binaryWith('11'))).join()).toMatch(/too short/i)
  })

  it('checks every slice of a universal binary, not only the first', () => {
    const universal = Buffer.concat([binaryWith(HARDENED_WIRE), binaryWith(DEFAULT_WIRE)])
    expect(parseFuseWires(universal)).toHaveLength(2)
    expect(verifyFuseWires(parseFuseWires(universal)).length).toBeGreaterThan(0)
  })

  it('requires RunAsNode OFF, with no remaining documented exception', () => {
    expect(FUSE_POLICY[0]).toMatchObject({ name: 'RunAsNode', enabled: false })
    expect(FUSE_POLICY[0]).not.toHaveProperty('exception')
    expect(Object.values(FUSE_POLICY).some((rule) => 'exception' in rule)).toBe(false)
  })

  it('fails a package whose RunAsNode fuse is still on', () => {
    const chars = HARDENED_WIRE.split('')
    chars[0] = '1'
    const problems = verifyFuseWires(parseFuseWires(binaryWith(chars.join(''))))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/RunAsNode is enabled, must be disabled/)
  })

  it('no production code in src/main sets or relies on ELECTRON_RUN_AS_NODE', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)) {
          if (readFileSync(full, 'utf8').includes('ELECTRON_RUN_AS_NODE')) offenders.push(full)
        }
      }
    }
    walk(join(ROOT, 'src', 'main'))
    expect(offenders).toEqual([])
  })
})

describe('packaged fuse check on a directory', () => {
  it('finds the macOS framework binary and rejects a package without one', () => {
    const dir = temp()
    expect(() => checkPackagedFuses(dir)).toThrow(/no Electron binary/i)
    const framework = join(dir, 'Metis.app/Contents/Frameworks/Electron Framework.framework/Versions/A')
    mkdirSync(framework, { recursive: true })
    writeFileSync(join(framework, 'Electron Framework'), binaryWith(HARDENED_WIRE))
    expect(findFuseBinaries(dir)).toHaveLength(1)
    expect(checkPackagedFuses(dir)).toEqual({ binaries: 1, problems: [] })
  })

  it('reports a wrong wire in a Windows executable, and ignores installers next to win-unpacked', () => {
    const dir = temp()
    const unpacked = join(dir, 'win-unpacked')
    mkdirSync(unpacked)
    writeFileSync(join(unpacked, 'Metis.exe'), binaryWith(DEFAULT_WIRE))
    writeFileSync(join(dir, 'Metis-Setup-1.0.0.exe'), Buffer.from('installer, no fuse wire'))
    expect(checkPackagedFuses(dir).problems.length).toBeGreaterThan(0)
    expect(checkPackagedFuses(unpacked).binaries).toBe(1)
    writeFileSync(join(unpacked, 'Metis.exe'), binaryWith(HARDENED_WIRE))
    expect(checkPackagedFuses(dir)).toEqual({ binaries: 1, problems: [] })
  })
})

describe('the fuses are wired into packaging', () => {
  it('electron-builder.yml flips exactly the policy at pack time', () => {
    const yml = read('electron-builder.yml')
    const block = yml.match(/^electronFuses:\r?\n((?: {2}.*\r?\n)+)/m)?.[1] ?? ''
    const wanted: Record<string, boolean> = {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true
    }
    for (const [key, value] of Object.entries(wanted)) {
      expect(block, key).toMatch(new RegExp(`^ {2}${key}: ${value}\\s*$`, 'm'))
    }
    expect(Object.keys(FUSE_POLICY)).toHaveLength(Object.keys(wanted).length)
  })

  it('every chain runs the packaged fuse check after electron-builder', () => {
    const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>
    for (const name of ['dist', 'dist:qa-identity', 'dist:local', 'dist:win']) {
      const chain = scripts[name]
      expect(chain.indexOf('check-electron-fuses.mjs'), name).toBeGreaterThan(chain.indexOf('electron-builder '))
    }
  })

  it('the Windows Store (appx) npm chain checks the fuses of its output after electron-builder (NEW-3)', () => {
    const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>
    const chain = scripts['dist:win:appx']
    expect(chain).toContain('node scripts/check-electron-fuses.mjs release-appx')
    expect(chain.indexOf('check-electron-fuses.mjs')).toBeGreaterThan(chain.indexOf('electron-builder '))
  })

  it('the lean release plan checks the fuses of the packaged app', () => {
    for (const options of [
      { target: 'mac', arch: 'arm64' },
      { target: 'win', arch: 'x64' }
    ]) {
      const { steps, appDir } = (
        leanReleasePlan as unknown as (o: Record<string, unknown>) => { steps: { args?: string[] }[]; appDir: string }
      )({
        ...options,
        hostArch: 'arm64'
      })
      const step = steps.findIndex((s) => s.args?.[0] === 'scripts/check-electron-fuses.mjs')
      expect(step).toBeGreaterThan(steps.findIndex((s) => s.args?.includes('electron-builder')))
      expect(steps[step].args).toContain(appDir)
    }
  })

  it('keeps disable-library-validation only with its documented reason', () => {
    const plist = read('build', 'entitlements.mac.plist')
    expect(plist).toMatch(/disable-library-validation[\s\S]*<true\/>/)
    expect(plist).toMatch(/ad-hoc[\s\S]*fuse/i)
  })

  // SEC-212 W11: the fuses protect the Electron binary and app.asar; they do not cover helper programs outside it.
  it('does not claim the fuses protect the helper programs outside app.asar', () => {
    const plist = read('build', 'entitlements.mac.plist')
    expect(plist).not.toMatch(/stop a local process from\s+injecting its own code into the signed binary/i)
    expect(plist).toMatch(/NOT cover[\s\S]*outside app\.asar/i)
    expect(plist).toMatch(/metis-mac-helper[\s\S]*ffmpeg[\s\S]*llama/i)
  })

  it('documents the Windows per-user install folder risk in the operations runbook', () => {
    const runbook = read('docs', 'runbooks', 'operations.md')
    expect(runbook).toMatch(/per-user/i)
    expect(runbook).toMatch(/%LOCALAPPDATA%/)
    expect(runbook).toMatch(/helper/i)
  })
})

describe('inspectable test copy (the packaged ASR gate)', () => {
  const INSPECT = 3

  it('turns on exactly the inspector fuse, in every wire, and leaves the input untouched', () => {
    const shipped = Buffer.concat([binaryWith(HARDENED_WIRE), binaryWith(HARDENED_WIRE)])
    const before = Buffer.from(shipped)
    const copy = withFuseEnabled(shipped, INSPECT)
    expect(shipped.equals(before)).toBe(true)
    const changed = [...copy].flatMap((byte, i) => (byte === shipped[i] ? [] : [i]))
    expect(changed).toHaveLength(2)
    for (const wire of parseFuseWires(copy)) {
      expect(String.fromCharCode(...wire.states)).toBe(
        HARDENED_WIRE.slice(0, INSPECT) + '1' + HARDENED_WIRE.slice(INSPECT + 1)
      )
    }
    // Only the inspector fuse differs from policy: the copy is not mistaken for a shipping binary.
    expect(verifyFuseWires(parseFuseWires(copy)).join('\n')).toMatch(/EnableNodeCliInspectArguments is enabled/)
    expect(verifyFuseWires(parseFuseWires(copy))).toHaveLength(2) // one problem per wire, nothing else
  })

  it('fails closed on a binary with no wire, a short wire or an unknown version', () => {
    expect(() => withFuseEnabled(Buffer.from('MZ-no-wire'), INSPECT)).toThrow(/no fuse wire/)
    expect(() => withFuseEnabled(binaryWith('10'), INSPECT)).toThrow(/cannot carry/)
    expect(() => withFuseEnabled(binaryWith(HARDENED_WIRE, 2), INSPECT)).toThrow(/cannot carry/)
    expect(() => withFuseEnabled(binaryWith('111r1111'), INSPECT)).toThrow(/removed or unreadable/)
  })

  it('every harness that needs the Node inspector drives the shared inspectable copy, never the shipped binary', () => {
    const harnesses: Array<[string[], RegExp]> = [
      [
        ['scripts', 'qa', 'packaged-smoke.mjs'],
        /spawn\(executable, \[`--remote-debugging-port=\$\{port\}`, `--inspect=/
      ],
      [['scripts', 'qa', 'windows-acceptance', 'lifecycle.mjs'], /spawn\(driveExe, appArgs/],
      [['scripts', 'qa', 'st-1.mjs'], /spawnCandidate\(inspectable\.exe,/],
      [['scripts', 'qa', 'history-design-capture.mjs'], /spawn\(inspectable\.exe,\s*\[`--remote-debugging-port/],
      [['scripts', 'qa', 'hosted-candidate-tls.mjs'], /ownedChild\(inspectable\.exe, \['--inspect=/]
    ]
    for (const [path, launch] of harnesses) {
      const src = read(...path)
      expect(src, path.join('/')).toMatch(/prepareInspectableCopy/)
      expect(src, path.join('/')).toMatch(launch)
    }
    expect(read('scripts', 'qa', 'packaged-smoke.mjs')).toMatch(/executable = inspectable\.exe/)
  })

  it('check-packaged-asr launches the copy, after proving the shipped package matches the policy', () => {
    const src = read('scripts', 'check-packaged-asr.mjs')
    expect(src).toMatch(/prepareInspectableCopy\(target,/)
    expect(src).toMatch(/const testTarget = inspectable\.exe/)
    expect(src).toMatch(/electron\.launch\(\{ executablePath: testTarget, env \}\)/)
    expect(src).not.toMatch(/electron\.launch\(\{ executablePath: target\b/)
    // The policy itself is unchanged: the shipped config still turns the inspector fuse off.
    expect(FUSE_POLICY[INSPECT]).toEqual({ name: 'EnableNodeCliInspectArguments', enabled: false })
    expect(read('electron-builder.yml')).toMatch(/enableNodeCliInspectArguments: false/)
  })
})
