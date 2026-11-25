import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), managedNodePath: '' }))
vi.mock('electron')
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: mocks.spawn
}))
vi.mock('./managed-node', () => ({
  ensureManagedNode: vi.fn(async () => ({ node: mocks.managedNodePath, npm: '', source: 'packaged' })),
  resolveManagedNode: vi.fn(() => ({ node: mocks.managedNodePath, npm: '', source: 'packaged' }))
}))

import { app } from 'electron'
import {
  assertReviewedLockfile,
  installManagedCli,
  managedCliEntry,
  MANAGED_CLIS,
  prepareManagedPackageForProduction,
  type PinnedNativeDeps
} from './cli-installer'

let root: string
let userData: string
let managedNodePath: string
let probe: 'success' | 'wrong-version' | 'nonzero' | 'hang'
let killBehavior: 'close' | 'never'
let lastChild: ReturnType<typeof childFixture>
let installOptions: { cwd?: string; env?: NodeJS.ProcessEnv } | undefined
let lockAtSpawn: string | null
let manifestAtSpawn: string | null
let keytarAtReadiness: boolean
const version = '0.4.6'
type Pin = { version: string; integrity: string }
const dustSpec = MANAGED_CLIS.dust as typeof MANAGED_CLIS.dust & { pin?: Pin; pinnedDeps?: PinnedNativeDeps }
const realPin = dustSpec.pin
const realDeps = dustSpec.pinnedDeps
const hostKey = `${process.platform}-${process.arch}`
const keytarUrl = 'https://example.invalid/keytar.tgz'
const sri = (bytes: Buffer): string => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
let requested: string[]

function childFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => {
      if (killBehavior === 'close') queueMicrotask(() => child.emit('close', null))
      return true
    })
  })
  return child
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'metis-dust-install-test-'))
  userData = join(root, 'profile')
  // The product deliberately runs Dust under the managed official Node runtime (native keytar ABI), not
  // Electron-as-node. Model the minimum real Node/npm layout so this contract tests the installer instead
  // of relying on Vitest's own bare node executable having an adjacent npm-cli.js.
  managedNodePath = join(root, 'managed-node', 'bin', 'node')
  const npmCli = join(root, 'managed-node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  mkdirSync(dirname(managedNodePath), { recursive: true })
  mkdirSync(dirname(npmCli), { recursive: true })
  writeFileSync(managedNodePath, '')
  writeFileSync(npmCli, '')
  mocks.managedNodePath = managedNodePath
  probe = 'success'
  killBehavior = 'close'
  installOptions = undefined
  lockAtSpawn = null
  manifestAtSpawn = null
  keytarAtReadiness = false
  requested = []
  vi.mocked(app.getPath).mockImplementation(() => userData)
  mocks.spawn.mockImplementation(
    (_command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
      const child = childFixture()
      lastChild = child
      const checking = args.includes('--version')
      if (!checking) {
        installOptions = options
        const read = (name: string): string | null =>
          existsSync(join(options.cwd ?? '', name)) ? readFileSync(join(options.cwd ?? '', name), 'utf8') : null
        lockAtSpawn = read('npm-shrinkwrap.json')
        manifestAtSpawn = read('package.json')
      } else {
        const native = join(dirname(dirname(args[0])), 'node_modules', 'keytar', 'build', 'Release', 'keytar.node')
        keytarAtReadiness = existsSync(native)
      }
      queueMicrotask(() => {
        if (!checking) {
          child.emit('close', 0)
        } else if (probe !== 'hang') {
          child.stdout.emit('data', Buffer.from(`Dust CLI v${probe === 'wrong-version' ? '0.4.5' : version}\n`))
          child.emit('close', probe === 'nonzero' ? 1 : 0)
        }
      })
      return child
    }
  )
})

afterEach(() => {
  if (realPin) dustSpec.pin = realPin
  else delete dustSpec.pin
  if (realDeps) dustSpec.pinnedDeps = realDeps
  else delete dustSpec.pinnedDeps
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  mocks.spawn.mockReset()
  rmSync(root, { recursive: true, force: true })
})

function writePackage(dir: string) {
  mkdirSync(dir, { recursive: true })
  const manifest = {
    name: '@dust-tt/dust-cli',
    version,
    dependencies: { diff: '^8.0.2', keytar: '^7.9.0' },
    devDependencies: { diff: '^8.0.2', 'ts-node': '^10.9.2' }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  return manifest
}

type LockEntry = Record<string, unknown>
type Lock = { packages: Record<string, LockEntry> } & Record<string, unknown>
const nativeBytes = Buffer.from('fake keytar native module')
const lockSha = (lock: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(lock, null, 2) + '\n')
    .digest('hex')

function fixtureLock(): Lock {
  const entry = (name: string, v: string): LockEntry => ({
    version: v,
    resolved: `https://registry.npmjs.org/${name}/-/${name}-${v}.tgz`,
    integrity: sri(Buffer.from(name))
  })
  return {
    name: '@dust-tt/dust-cli',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: '@dust-tt/dust-cli', version, dependencies: { diff: '^8.0.2', keytar: '^7.9.0' } },
      'node_modules/diff': entry('diff', '8.0.2'),
      'node_modules/keytar': { ...entry('keytar', '7.9.0'), hasInstallScript: true }
    }
  }
}

interface StageOptions {
  integrityValid?: boolean
  lock?: (lock: Lock) => void
  lockSha256?: string
  keytar?: 'good' | 'tampered' | 'no-entry'
  keytarPlatforms?: string[]
}

function keytarArchive(kind: 'good' | 'no-entry'): Buffer {
  const source = join(root, 'keytar-source')
  mkdirSync(join(source, 'build', 'Release'), { recursive: true })
  if (kind === 'good') writeFileSync(join(source, 'build', 'Release', 'keytar.node'), nativeBytes)
  writeFileSync(join(source, 'build', 'Release', 'extra.txt'), 'must not be placed')
  const archive = join(root, 'keytar.tgz')
  execFileSync('tar', ['-czf', archive, '-C', source, 'build'])
  return readFileSync(archive)
}

function stageDownload(opts: StageOptions = {}) {
  const source = join(root, 'archive-source')
  writePackage(join(source, 'package'))
  mkdirSync(join(source, 'package', 'dist'), { recursive: true })
  writeFileSync(join(source, 'package', 'dist', 'index.js'), 'console.log("Dust CLI v0.4.6")\n')
  const archive = join(root, 'dust.tgz')
  execFileSync('tar', ['-czf', archive, '-C', source, 'package'])
  const bytes = readFileSync(archive)
  const integrity = sri(opts.integrityValid === false ? Buffer.from('tampered') : bytes)
  // The test pins its own fixture: production pins the real published release (asserted separately below).
  dustSpec.pin = { version, integrity }
  const lock = fixtureLock()
  opts.lock?.(lock)
  const kind = opts.keytar === 'no-entry' ? 'no-entry' : 'good'
  const keytarBytes = keytarArchive(kind)
  const pinned = opts.keytar === 'tampered' ? Buffer.from('not the pinned archive') : keytarBytes
  const archives = Object.fromEntries(
    (opts.keytarPlatforms ?? [hostKey]).map((key) => [
      key,
      { url: keytarUrl, sha256: createHash('sha256').update(keytarBytes).digest('hex') }
    ])
  )
  dustSpec.pinnedDeps = {
    lockfile: lock as PinnedNativeDeps['lockfile'],
    lockfileSha256: opts.lockSha256 ?? lockSha(lock),
    keytar: { version: '7.9.0', archives }
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      requested.push(String(input))
      if (String(input).includes('registry.npmjs.org')) {
        return new Response(
          JSON.stringify({ version, dist: { tarball: 'https://example.invalid/dust.tgz', integrity } })
        )
      }
      if (String(input) === keytarUrl) return new Response(pinned)
      return new Response(bytes)
    })
  )
  return { bytes, integrity, lock, nativeBytes }
}

function previousInstall(previousVersion = version) {
  const installRoot = join(userData, 'managed-cli', 'dust')
  const entry = join(installRoot, previousVersion, 'package', 'dist', 'index.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, 'previous working entry')
  const pointer = JSON.stringify({ version: previousVersion, entry })
  writeFileSync(join(installRoot, 'current.json'), pointer)
  return { installRoot, entry, pointer }
}

describe('MQA-317 — Dust runtime dependencies and pre-promotion readiness', () => {
  it('removes only dev keys duplicated in runtime dependencies without changing runtime ranges', () => {
    const dir = join(root, 'package')
    const original = writePackage(dir)
    prepareManagedPackageForProduction(dir)
    const normalized = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(normalized.dependencies).toEqual(original.dependencies)
    expect(normalized.devDependencies).toEqual({ 'ts-node': '^10.9.2' })
    expect(normalized.name).toBe(original.name)
    expect(normalized.version).toBe(original.version)
  })

  it('leaves package bytes untouched if there is no duplicate dev dependency', () => {
    const dir = join(root, 'package')
    mkdirSync(dir)
    const original = '{"dependencies":{"diff":"^8.0.2"},"devDependencies":{"ts-node":"^10.9.2"}}\n'
    writeFileSync(join(dir, 'package.json'), original)
    prepareManagedPackageForProduction(dir)
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(original)
  })

  it('normalizes only after SRI verification, uses --omit=dev, and promotes only after the real entry version check', async () => {
    vi.stubEnv('DUST_API_KEY', 'synthetic-do-not-inherit')
    vi.stubEnv('DUST_WORKSPACE_ID', 'synthetic-do-not-inherit')
    stageDownload()
    const phases: string[] = []
    const installed = await installManagedCli('dust', (p) => phases.push(p.phase))
    expect(phases.at(-1)).toBe('done')
    expect(managedCliEntry('dust')).toEqual(installed)
    const normalized = JSON.parse(readFileSync(join(dirname(dirname(installed.entry)), 'package.json'), 'utf8'))
    expect(normalized.dependencies.diff).toBe('^8.0.2')
    expect(normalized.devDependencies).toBeUndefined()
    const npmCall = mocks.spawn.mock.calls.find(([, args]) => args.includes('ci'))
    expect(npmCall?.[1]).toContain('--omit=dev')
    expect(npmCall?.[1]).toContain('--ignore-scripts')
    const readinessCall = mocks.spawn.mock.calls.find(([, args]) => args.includes('--version'))
    expect(readinessCall?.[0]).toBe(managedNodePath)
    expect(readinessCall?.[1]).toEqual([expect.stringContaining('.tmp-'), '--version'])
    const env = readinessCall?.[2].env as NodeJS.ProcessEnv
    expect(env.HOME).not.toBe(process.env.HOME)
    expect(env.HOME).not.toBe(userData)
    expect(env.XDG_CONFIG_HOME).toContain(env.HOME)
    expect(env.DUST_API_KEY).toBeUndefined()
    expect(env.DUST_WORKSPACE_ID).toBeUndefined()
    expect(existsSync(env.HOME!)).toBe(false)
    expect(installOptions?.cwd).toContain('.tmp-')
  })

  it('does not normalize, install dependencies, or run a readiness process when SRI is invalid', async () => {
    stageDownload({ integrityValid: false })
    await expect(installManagedCli('dust', () => {})).rejects.toThrow(/integrity/i)
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(existsSync(join(userData, 'managed-cli', 'dust'))).toBe(false)
  })

  it.each([
    'wrong-version',
    'nonzero'
  ] as const)('preserves an existing same-version installation on %s readiness failure', async (failure) => {
    stageDownload()
    const previous = previousInstall()
    probe = failure
    await expect(installManagedCli('dust', () => {})).rejects.toThrow(/startup check/i)
    expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
    expect(readFileSync(join(previous.installRoot, 'current.json'), 'utf8')).toBe(previous.pointer)
    expect(readdirSync(previous.installRoot).sort()).toEqual([version, 'current.json'].sort())
  })

  it('rejects a hanging readiness check at 30 seconds, kills it, and preserves the previous same-version install', async () => {
    stageDownload()
    const previous = previousInstall()
    vi.useFakeTimers()
    probe = 'hang'
    const result = installManagedCli('dust', () => {}).then(
      () => ({ error: null }),
      (error: Error) => ({ error })
    )
    await vi.waitFor(() => expect(mocks.spawn.mock.calls.some(([, args]) => args.includes('--version'))).toBe(true))
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await result).error?.message).toMatch(/startup check.*timed out/i)
    expect(lastChild.kill).toHaveBeenCalledWith('SIGTERM')
    expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
    expect(readFileSync(join(previous.installRoot, 'current.json'), 'utf8')).toBe(previous.pointer)
    expect(readdirSync(previous.installRoot).sort()).toEqual([version, 'current.json'].sort())
  })

  it('cancels readiness without replacing the prior pointer and removes staging data', async () => {
    stageDownload()
    const previous = previousInstall('0.4.5')
    probe = 'hang'
    const controller = new AbortController()
    const result = installManagedCli('dust', () => {}, controller.signal).then(
      () => ({ error: null }),
      (error: Error) => ({ error })
    )
    await vi.waitFor(() => expect(mocks.spawn.mock.calls.some(([, args]) => args.includes('--version'))).toBe(true))
    controller.abort()
    expect((await result).error?.message).toBe('cancelled')
    expect(lastChild.kill).toHaveBeenCalledWith('SIGTERM')
    expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
    expect(readFileSync(join(previous.installRoot, 'current.json'), 'utf8')).toBe(previous.pointer)
    expect(readdirSync(previous.installRoot).sort()).toEqual(['0.4.5', 'current.json'].sort())
  })

  it('waits for the killed child to close before settling cancellation or deleting its staged files', async () => {
    stageDownload()
    const previous = previousInstall()
    probe = 'hang'
    killBehavior = 'never'
    const controller = new AbortController()
    let settled = false
    const result = installManagedCli('dust', () => {}, controller.signal)
      .then(
        () => ({ error: null }),
        (error: Error) => ({ error })
      )
      .finally(() => {
        settled = true
      })
    await vi.waitFor(() => expect(mocks.spawn.mock.calls.some(([, args]) => args.includes('--version'))).toBe(true))
    const readinessCall = mocks.spawn.mock.calls.find(([, args]) => args.includes('--version'))!
    controller.abort()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(lastChild.kill).toHaveBeenCalledWith('SIGTERM')
    expect(settled).toBe(false)
    expect(existsSync(readinessCall[1][0])).toBe(true)
    expect(existsSync(readinessCall[2].env.HOME)).toBe(true)
    expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
    lastChild.emit('close', null)
    expect((await result).error?.message).toBe('cancelled')
    expect(existsSync(readinessCall[1][0])).toBe(false)
    expect(existsSync(readinessCall[2].env.HOME)).toBe(false)
    expect(readFileSync(join(previous.installRoot, 'current.json'), 'utf8')).toBe(previous.pointer)
  })

  it('rejects oversized stdout before decoding and ignores further bytes while terminating or settled', async () => {
    stageDownload()
    const previous = previousInstall()
    probe = 'hang'
    killBehavior = 'never'
    const result = installManagedCli('dust', () => {}).then(
      () => ({ error: null }),
      (error: Error) => ({ error })
    )
    await vi.waitFor(() => expect(mocks.spawn.mock.calls.some(([, args]) => args.includes('--version'))).toBe(true))
    const child = lastChild
    const oversized = Buffer.alloc(1025, 'x')
    const decodeOversized = vi.spyOn(oversized, 'toString')
    const late = Buffer.from('late noisy output')
    const decodeLate = vi.spyOn(late, 'toString')
    try {
      child.stdout.emit('data', oversized)
      expect(decodeOversized).not.toHaveBeenCalled()
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      child.stdout.emit('data', late)
      expect(decodeLate).not.toHaveBeenCalled()
      child.emit('close', null)
      expect((await result).error?.message).toMatch(/unexpected output/)
      child.stdout.emit('data', late)
      expect(decodeLate).not.toHaveBeenCalled()
      expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
    } finally {
      child.emit('close', null)
      await result
    }
  })

  it('escalates a stuck child, bounds cancellation, and defers locked-tree cleanup until exit is confirmed', async () => {
    stageDownload()
    const previous = previousInstall()
    vi.useFakeTimers()
    probe = 'hang'
    killBehavior = 'never'
    const controller = new AbortController()
    const result = installManagedCli('dust', () => {}, controller.signal).then(
      () => ({ error: null }),
      (error: Error) => ({ error })
    )
    await vi.waitFor(() => expect(mocks.spawn.mock.calls.some(([, args]) => args.includes('--version'))).toBe(true))
    const readinessCall = mocks.spawn.mock.calls.find(([, args]) => args.includes('--version'))!
    controller.abort()
    await vi.advanceTimersByTimeAsync(1000)
    expect(lastChild.kill).toHaveBeenNthCalledWith(2, 'SIGKILL')
    await vi.advanceTimersByTimeAsync(1000)
    expect((await result).error?.message).toBe('cancelled')
    expect(existsSync(readinessCall[1][0])).toBe(true)
    expect(existsSync(readinessCall[2].env.HOME)).toBe(true)
    expect(readFileSync(join(previous.installRoot, 'current.json'), 'utf8')).toBe(previous.pointer)
    lastChild.emit('close', null)
    expect(existsSync(readinessCall[1][0])).toBe(false)
    expect(existsSync(readinessCall[2].env.HOME)).toBe(false)
    expect(readFileSync(previous.entry, 'utf8')).toBe('previous working entry')
  })
  describe('SEC-06 — the Dust CLI install is pinned', () => {
    it('pins the reviewed release in production: an exact version and a sha512 integrity', () => {
      expect(realPin).toEqual({ version: '0.4.6', integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]{86}==$/) })
    })

    it('resolves the pinned version, never the moving latest tag', async () => {
      stageDownload()
      await installManagedCli('dust', () => {})
      const lookup = requested.find((url) => url.includes('registry.npmjs.org'))
      expect(lookup).toBe(`https://registry.npmjs.org/@dust-tt%2fdust-cli/${version}`)
      expect(requested.some((url) => url.includes('/latest'))).toBe(false)
    })

    it('rejects a registry answer for a different version and installs nothing', async () => {
      const { bytes, integrity } = stageDownload()
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({ version: '0.9.9', dist: { tarball: 'https://example.invalid/dust.tgz', integrity } })
            )
        )
      )
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/pinned/i)
      expect(bytes.length).toBeGreaterThan(0)
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(existsSync(join(userData, 'managed-cli', 'dust'))).toBe(false)
    })

    it('rejects a registry integrity that differs from the pin, even when the bytes match what the registry says', async () => {
      const { bytes } = stageDownload()
      const swapped = Buffer.concat([bytes, Buffer.from('x')]) // a different, self-consistent tarball
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: Parameters<typeof fetch>[0]) =>
          String(input).includes('registry.npmjs.org')
            ? new Response(
                JSON.stringify({
                  version,
                  dist: { tarball: 'https://example.invalid/dust.tgz', integrity: sri(swapped) }
                })
              )
            : new Response(swapped)
        )
      )
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/integrity/i)
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(existsSync(join(userData, 'managed-cli', 'dust'))).toBe(false)
    })
  })
  describe('SEC-06 follow-up — reviewed lockfile, no install scripts, hash-pinned keytar', () => {
    const nothingWritten = (): void => {
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(existsSync(join(userData, 'managed-cli', 'dust'))).toBe(false)
    }

    it('installs from the lockfile with npm ci --ignore-scripts, never npm install', async () => {
      const { lock } = stageDownload()
      await installManagedCli('dust', () => {})
      const npmCall = mocks.spawn.mock.calls.find(([, args]) => !args.includes('--version'))
      expect(npmCall?.[1].slice(1)).toEqual(['ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit'])
      expect(JSON.parse(lockAtSpawn ?? 'null')).toEqual(lock)
      expect(JSON.parse(manifestAtSpawn ?? '{}').devDependencies).toBeUndefined()
    })

    it('places only keytar.node from the hash-verified archive, before the readiness check', async () => {
      stageDownload()
      const installed = await installManagedCli('dust', () => {})
      const release = join(dirname(dirname(installed.entry)), 'node_modules', 'keytar', 'build', 'Release')
      expect(readFileSync(join(release, 'keytar.node'))).toEqual(nativeBytes)
      expect(readdirSync(release)).toEqual(['keytar.node'])
      expect(keytarAtReadiness).toBe(true)
    })

    it('refuses a keytar archive whose sha256 differs from the pin, writing and spawning nothing', async () => {
      stageDownload({ keytar: 'tampered' })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/keytar.*sha256/i)
      nothingWritten()
    })

    it('refuses a pinned keytar archive that has no build/Release/keytar.node entry', async () => {
      stageDownload({ keytar: 'no-entry' })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/keytar\.node/i)
      nothingWritten()
    })

    it('refuses a platform with no reviewed keytar build before fetching it', async () => {
      stageDownload({ keytarPlatforms: [] })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/no reviewed keytar build/i)
      expect(requested).not.toContain(keytarUrl)
      nothingWritten()
    })

    it('refuses a lockfile whose bytes do not match the reviewed sha256, before any fetch of keytar', async () => {
      stageDownload({ lockSha256: 'f'.repeat(64) })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/lockfile.*reviewed/i)
      expect(requested).not.toContain(keytarUrl)
      nothingWritten()
    })

    it.each([
      ['has no integrity', (e: LockEntry) => delete e.integrity],
      ['has a sha1 integrity', (e: LockEntry) => (e.integrity = 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwI=')],
      ['resolves outside the npm registry', (e: LockEntry) => (e.resolved = 'https://example.invalid/diff.tgz')],
      ['resolves to a git source', (e: LockEntry) => (e.resolved = 'git+ssh://git@example.invalid/diff.git')]
    ])('refuses a lockfile entry that %s, even when the reviewed hash matches', async (_name, mutate) => {
      stageDownload({ lock: (lock) => mutate(lock.packages['node_modules/diff']) })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/lockfile.*node_modules\/diff/i)
      expect(requested).not.toContain(keytarUrl)
      nothingWritten()
    })

    it('refuses a bundled entry whose parent package is not in the lockfile', async () => {
      stageDownload({
        lock: (lock) => {
          lock.packages['node_modules/ghost/node_modules/x'] = { version: '1.0.0', inBundle: true }
        }
      })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/lockfile.*node_modules\/ghost/i)
      nothingWritten()
    })

    it('refuses a lockfile whose root dependencies differ from the package, before anything is written', async () => {
      stageDownload({
        lock: (lock) => {
          ;(lock.packages[''].dependencies as Record<string, string>).diff = '^9.0.0'
        }
      })
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/lockfile.*package\.json/i)
      expect(requested).not.toContain(keytarUrl)
      nothingWritten()
    })

    it('stops reading a keytar download once it passes the 4 MB cap, without buffering the rest', async () => {
      stageDownload()
      const staged = fetch
      let pulled = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (String(input) !== keytarUrl) return staged(input, init)
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 1
              if (pulled > 40) controller.close()
              else controller.enqueue(new Uint8Array(1024 * 1024))
            }
          })
          return new Response(body)
        })
      )
      await expect(installManagedCli('dust', () => {})).rejects.toThrow(/larger than expected/i)
      expect(pulled).toBeLessThan(10)
      nothingWritten()
    })

    it('keeps the installer under the 800-line file limit by holding the pinned-deps code in its own module', () => {
      const lines = readFileSync(join(__dirname, 'cli-installer.ts'), 'utf8').split('\n').length
      expect(lines).toBeLessThanOrEqual(800)
      expect(existsSync(join(__dirname, 'cli-installer-pinned-deps.ts'))).toBe(true)
    })

    it('ships a reviewed lockfile and a sha256 for every supported keytar build', () => {
      const deps = realDeps as PinnedNativeDeps
      expect(deps.keytar.version).toBe('7.9.0')
      expect(Object.keys(deps.keytar.archives).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'win32-x64'])
      for (const archive of Object.values(deps.keytar.archives)) {
        expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/)
        const file = 'keytar-v7.9.0-napi-v3-'
        expect(archive.url).toMatch(/^https:\/\/github\.com\/.+\/download\/v7\.9\.0\//)
        expect(archive.url).toContain(file)
        expect(archive.url).toMatch(/\.tar\.gz$/)
      }
      expect(() =>
        assertReviewedLockfile(deps.lockfile, deps.lockfileSha256, { name: '@dust-tt/dust-cli', version })
      ).not.toThrow()
      expect(deps.lockfile.packages?.['node_modules/keytar']?.version).toBe(deps.keytar.version)
    })
  })
})
