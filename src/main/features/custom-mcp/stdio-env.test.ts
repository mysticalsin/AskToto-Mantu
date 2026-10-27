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

  it('W4: a planted SystemRoot/WINDIR never reaches the child PATH or environment', () => {
    const env = buildStdioEnv({
      platform: 'win32',
      baseEnv: { ...WIN_BASE, SystemRoot: 'C:\\Users\\Public\\evil', WINDIR: 'C:\\Users\\Public\\evil' }
    })
    expect(env.PATH).toBe('C:\\Windows\\System32;C:\\Windows')
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
    expect(JSON.stringify(env)).not.toContain('evil')
  })

  it('posix passes only the allowlist with a minimal PATH', () => {
    const env = buildStdioEnv({ platform: 'darwin', baseEnv: POSIX_BASE })
    expect(Object.keys(env).sort()).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR'])
    expect(env.PATH).toBe('/usr/bin:/bin')
  })

  it('merges allowlisted registration env (MCP_* names and a few presentation/locale names)', () => {
    const env = buildStdioEnv({
      platform: 'darwin',
      baseEnv: POSIX_BASE,
      registrationEnv: { MCP_REGION: 'eu', LOG_LEVEL: 'info', TZ: 'UTC', NO_COLOR: '1' }
    })
    expect(env).toMatchObject({ MCP_REGION: 'eu', LOG_LEVEL: 'info', TZ: 'UTC', NO_COLOR: '1' })
  })

  it.each([
    'MY_REGION',
    'HTTPS_PROXY',
    'SSL_CERT_FILE',
    'GOPATH',
    'RANDOM_NAME'
  ])('refuses %s: not on the allowlist, on both platforms', (key) => {
    for (const platform of ['win32', 'darwin'] as const) {
      expect(() => buildStdioEnv({ platform, baseEnv: {}, registrationEnv: { [key]: 'x' } })).toThrow(StdioEnvError)
    }
  })

  it.each([
    'NODE_PATH',
    'node_extra_ca_certs',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'PYTHONPATH',
    'PYTHONHOME',
    'PYTHONSTARTUP',
    'JAVA_TOOL_OPTIONS',
    '_JAVA_OPTIONS',
    'JDK_JAVA_OPTIONS',
    'BASH_ENV',
    'ENV',
    'ComSpec',
    'PATHEXT',
    'PATH',
    'Path',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'ELECTRON_RUN_AS_NODE',
    'MCP_TLS_VERIFY',
    'SSL_TLS_MODE',
    'COR_PROFILER',
    'COR_ENABLE_PROFILING',
    'CORECLR_PROFILER',
    'CORECLR_PROFILER_PATH',
    'CORECLR_ENABLE_PROFILING',
    'DOTNET_STARTUP_HOOKS',
    'DOTNET_gcServer',
    'COMPLUS_Version',
    'SSLKEYLOGFILE',
    'OPENSSL_CONF',
    'OPENSSL_ENGINES',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'REQUESTS_CA_BUNDLE',
    'CURL_CA_BUNDLE',
    'HTTPS_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'GCONV_PATH',
    'BASH_FUNC_foo',
    'PROMPT_COMMAND',
    'CLASSPATH',
    'GEM_HOME',
    'LUA_INIT',
    'GIT_SSH_COMMAND',
    'npm_config_registry',
    'DENO_DIR',
    'BUN_CONFIG_REGISTRY',
    'UV_INDEX_URL',
    'PIP_INDEX_URL'
  ])('always drops the hook %s, even when an admin pins it', (key) => {
    for (const platform of ['win32', 'darwin'] as const) {
      expect(() => buildStdioEnv({ platform, baseEnv: {}, registrationEnv: { [key]: 'x' } })).toThrow(StdioEnvError)
      expect(() =>
        buildStdioEnv({ platform, baseEnv: {}, registrationEnv: { [key]: 'x' }, adminEnvKeys: [key] })
      ).toThrow(StdioEnvError)
    }
  })

  it.each([
    'MCP_DB_PASSWORD',
    'MCP_API_KEY',
    'MCP_SECRET',
    'MCP_TOKEN',
    'MCP_PASSWD',
    'MCP_CREDENTIAL'
  ])('refuses secret-looking %s unless the admin pinned that exact name', (key) => {
    expect(() => buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { [key]: 'x' } })).toThrow(
      StdioEnvError
    )
    expect(() =>
      buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { [key]: 'x' }, adminEnvKeys: ['MCP_OTHER'] })
    ).toThrow(StdioEnvError)
    expect(
      buildStdioEnv({ platform: 'darwin', baseEnv: {}, registrationEnv: { [key]: 'x' }, adminEnvKeys: [key] })[key]
    ).toBe('x')
  })

  it('an admin-pinned name outside the allowlist is accepted (but never a hook)', () => {
    const env = buildStdioEnv({
      platform: 'darwin',
      baseEnv: {},
      registrationEnv: { VENDOR_REGION: 'eu' },
      adminEnvKeys: ['VENDOR_REGION']
    })
    expect(env.VENDOR_REGION).toBe('eu')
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
