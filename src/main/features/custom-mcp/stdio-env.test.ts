import { describe, expect, it } from 'vitest'
import { buildStdioEnv, StdioEnvError } from './stdio-env'

// Obviously fake values only.
const WIN_BASE = {
  SystemRoot: 'C:\\Windows',
  WINDIR: 'C:\\Windows',
  TEMP: 'C:\\Users\\fake\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\fake\\AppData\\Local\\Temp',
  USERPROFILE: 'C:\\Users\\fake',
  APPDATA: 'C:\\Users\\fake\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\fake\\AppData\\Local',
  PATH: 'C:\\evil;C:\\Windows',
  NODE_OPTIONS: '--require x',
  ELECTRON_RUN_AS_NODE: '1',
  GITHUB_TOKEN: 'fake-token',
  AWS_SECRET_ACCESS_KEY: 'fake',
  OTHER: 'nope'
}
const POSIX_BASE = {
  HOME: '/home/fake',
  TMPDIR: '/tmp',
  LANG: 'en_US.UTF-8',
  PATH: '/evil/bin:/usr/bin',
  LD_PRELOAD: '/x.so',
  DYLD_INSERT_LIBRARIES: '/x.dylib',
  API_KEY: 'fake',
  SHELL: '/bin/zsh'
}

describe('buildStdioEnv', () => {
  it('win32 passes only the allowlist with a minimal PATH', () => {
    const env = buildStdioEnv({ platform: 'win32', baseEnv: WIN_BASE })
    expect(Object.keys(env).sort()).toEqual(
      ['APPDATA', 'LOCALAPPDATA', 'PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'WINDIR'].sort()
    )
    expect(env.PATH).toBe('C:\\Windows\\System32;C:\\Windows')
    expect(env.PATH).not.toContain('evil')
  })

  it('win32 matches base keys case-insensitively', () => {
    const env = buildStdioEnv({ platform: 'win32', baseEnv: { SYSTEMROOT: 'C:\\Windows', Temp: 'C:\\t' } })
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.TEMP).toBe('C:\\t')
  })

  it('posix passes only the allowlist with a minimal PATH', () => {
    const env = buildStdioEnv({ platform: 'darwin', baseEnv: POSIX_BASE })
    expect(Object.keys(env).sort()).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR'])
    expect(env.PATH).toBe('/usr/bin:/bin')
  })

  it('merges harmless registration env', () => {
    const env = buildStdioEnv({ platform: 'darwin', baseEnv: POSIX_BASE, registrationEnv: { MY_REGION: 'eu' } })
    expect(env.MY_REGION).toBe('eu')
  })

  it.each([
    'NODE_OPTIONS',
    'node_options',
    'ELECTRON_RUN_AS_NODE',
    'electron_foo',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES',
    'MY_API_KEY',
    'github_token',
    'CLIENT_SECRET'
  ])('refuses %s in registration env without echoing the value', (key) => {
    let err: unknown
    try {
      buildStdioEnv({ platform: 'darwin', baseEnv: POSIX_BASE, registrationEnv: { [key]: 'fake-value-123' } })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(StdioEnvError)
    expect(String((err as Error).message)).not.toContain('fake-value-123')
  })

  it('refuses overriding allowlisted keys (PATH hijack), case-insensitively on win32', () => {
    expect(() =>
      buildStdioEnv({ platform: 'win32', baseEnv: WIN_BASE, registrationEnv: { Path: 'C:\\evil' } })
    ).toThrow(StdioEnvError)
    expect(() => buildStdioEnv({ platform: 'darwin', baseEnv: POSIX_BASE, registrationEnv: { HOME: '/x' } })).toThrow(
      StdioEnvError
    )
  })

  it('refuses malformed keys and NUL values', () => {
    expect(() => buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { 'A=B': 'x' } })).toThrow(
      StdioEnvError
    )
    expect(() => buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { '': 'x' } })).toThrow(
      StdioEnvError
    )
    expect(() => buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { OK: 'a\0b' } })).toThrow(
      StdioEnvError
    )
  })
})
