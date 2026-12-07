import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))

vi.mock('./cli-installer', () => ({
  managedCliEntry: () => null,
  managedCliCommand: () => null,
  installManagedCli: async () => {
    throw new Error('managed install unavailable in this test')
  },
  requireManagedNodePath: () => '/managed/node'
}))

import { cliEnv } from './cli'

const exec = promisify(execFile)
const dirs: string[] = []

function fakeClaude(): string {
  const dir = mkdtempSync(join(tmpdir(), 'metis-cli-fake-'))
  dirs.push(dir)
  const bin = join(dir, 'fake-claude.mjs')
  writeFileSync(
    bin,
    [
      'if (process.env.HOME && process.env.USER) {',
      '  console.log(\'{"loggedIn":true}\')',
      '} else {',
      '  console.log(\'{"loggedIn":false}\')',
      '}',
      ''
    ].join('\n')
  )
  chmodSync(bin, 0o755)
  return bin
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('claude status child env', () => {
  it('a fake CLI reports loggedIn only when the probe keeps HOME and USER', async () => {
    const home = mkdtempSync(join(tmpdir(), 'metis-cli-home-'))
    dirs.push(home)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USER', 'fixture-user')
    vi.stubEnv('LOGNAME', 'fixture-user')
    vi.stubEnv('TMPDIR', home)
    vi.stubEnv('PATH', '/usr/bin:/bin')
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-should-not-leak')
    const env = cliEnv('claude-cli')
    const { stdout } = await exec(process.execPath, [fakeClaude()], { env, timeout: 5_000 })
    expect(stdout.trim()).toBe('{"loggedIn":true}')
    expect(env.HOME).toBe(home)
    expect(env.USER).toBe('fixture-user')
    expect(env.LOGNAME).toBe('fixture-user')
    expect(env.TMPDIR).toBe(home)
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('a Finder PATH gains ~/.local/bin, Homebrew, and /usr/local/bin without a shell', () => {
    const previous = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const home = '/Users/example-owner'
    vi.stubEnv('HOME', home)
    vi.stubEnv('USER', 'example-owner')
    vi.stubEnv('PATH', '/usr/bin:/bin')
    try {
      const env = cliEnv('claude-cli')
      expect(env.PATH?.split(':').slice(0, 3)).toEqual([
        `${home}/.local/bin`,
        '/opt/homebrew/bin',
        '/usr/local/bin'
      ])
      expect(env.PATH).toContain('/usr/bin:/bin')
      expect(env.PATH).not.toContain('shell')
    } finally {
      Object.defineProperty(process, 'platform', { value: previous, configurable: true })
    }
  })

  it('does not prepend those bins on Windows', () => {
    const previous = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('HOME', '/Users/example-owner')
    vi.stubEnv('PATH', '/usr/bin:/bin')
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    vi.stubEnv('windir', 'C:\\Windows')
    try {
      const env = cliEnv('codex-cli')
      expect(env.PATH ?? '').not.toContain('/opt/homebrew/bin')
      expect(env.PATH ?? '').not.toContain('/.local/bin')
    } finally {
      Object.defineProperty(process, 'platform', { value: previous, configurable: true })
    }
  })

  it('a home path with a colon is not inserted into PATH', () => {
    const previous = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    vi.stubEnv('HOME', '/Users/evil:/tmp')
    vi.stubEnv('USER', 'example-owner')
    vi.stubEnv('PATH', '/usr/bin:/bin')
    try {
      const env = cliEnv('claude-cli')
      expect(env.PATH?.split(':')).not.toContain('/Users/evil')
      expect(env.PATH?.startsWith('/opt/homebrew/bin:/usr/local/bin:')).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', { value: previous, configurable: true })
    }
  })
})
