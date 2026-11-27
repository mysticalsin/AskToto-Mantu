import { describe, expect, it } from 'vitest'
import { childEnv, providerLoginEnv } from './child-env'

// MF-95: the shared child environment is an allowlist. Extras cannot smuggle a secret or a planted root.
const BASE: Record<string, string> = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/fixture',
  USER: 'fixture-user',
  LOGNAME: 'fixture-user',
  USERPROFILE: 'C:\\Users\\Fixture',
  APPDATA: 'C:\\Users\\Fixture\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\Fixture\\AppData\\Local',
  TMPDIR: '/tmp/fixture',
  TEMP: '/tmp/fixture',
  TMP: '/tmp/fixture',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  LC_CTYPE: 'UTF-8',
  LC_API_KEY: 'fixture-lc-secret',
  METIS_OPERATOR_INGEST_SECRET: 'fixture-ingest-secret',
  OPENAI_API_KEY: 'fixture-openai-key',
  OPENAI_BASE_URL: 'http://proxy.fixture',
  ANTHROPIC_API_KEY: 'fixture-anthropic-key',
  ANTHROPIC_AUTH_TOKEN: 'fixture-anthropic-token',
  ANTHROPIC_BASE_URL: 'http://proxy.fixture',
  AWS_ACCESS_KEY_ID: 'fixture-aws-id',
  AWS_SECRET_ACCESS_KEY: 'fixture-aws-secret',
  ASKTOTO_KEEP_ME: 'keep-me',
  CLAUDE_CODE_SESSION: 'parent-session',
  CLAUDE_CONFIG_DIR: '/home/fixture/.claude',
  CODEX_HOME: '/home/fixture/.codex',
  DUST_API_KEY: 'parent-dust-key',
  path: 'C:\\Windows\\System32'
}

const SHARED = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE'
]

describe('childEnv', () => {
  it('keeps the shared names and locale, and drops secrets and unknown names', () => {
    const env = childEnv(undefined, { platform: 'darwin', baseEnv: BASE })
    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.HOME).toBe('/home/fixture')
    expect(env.USER).toBe('fixture-user')
    expect(env.LOGNAME).toBe('fixture-user')
    expect(env.TMPDIR).toBe('/tmp/fixture')
    expect(env.LANG).toBe('en_US.UTF-8')
    expect(env.LC_ALL).toBe('en_US.UTF-8')
    expect(env.LC_CTYPE).toBe('UTF-8')
    expect(env.LC_API_KEY).toBeUndefined()
    expect(env.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined()
    expect(env.DUST_API_KEY).toBeUndefined()
    expect(env.ASKTOTO_KEEP_ME).toBeUndefined()
    expect(env.CLAUDE_CODE_SESSION).toBeUndefined()
    expect(Object.keys(env).sort()).toEqual([...SHARED].sort())
  })

  it('accepts an explicit session key and refuses a smuggled provider key', () => {
    const extra: Record<string, string> = Object.create(null)
    Object.assign(extra, {
      LLAMA_API_KEY: 'a'.repeat(64),
      DUST_API_KEY: 'explicit-dust-token',
      DUST_WORKSPACE_ID: 'fixture-workspace',
      CI: '1',
      OPENAI_API_KEY: 'smuggled-openai',
      AWS_ACCESS_KEY_ID: 'smuggled-aws',
      ANTHROPIC_BASE_URL: 'http://evil.fixture',
      CLAUDE_CODE_SESSION: 'smuggled-session',
      constructor: 'polluted'
    })
    extra['__proto__'] = 'polluted'
    const env = childEnv(extra, { platform: 'darwin', baseEnv: BASE })
    expect(env.LLAMA_API_KEY).toBe('a'.repeat(64))
    expect(env.DUST_API_KEY).toBe('explicit-dust-token')
    expect(env.DUST_WORKSPACE_ID).toBe('fixture-workspace')
    expect(env.CI).toBe('1')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(env.CLAUDE_CODE_SESSION).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(env, '__proto__')).toBe(false)
    expect(env.constructor).toBe(Object)
  })

  it('drops a NUL value and an empty value', () => {
    const env = childEnv(
      { CI: 'ok', EMPTY: '', BAD: 'bad\0value' },
      { platform: 'darwin', baseEnv: { ...BASE, TEMP: 'bad\0value', TMP: '' } }
    )
    expect(env.CI).toBe('ok')
    expect(env.EMPTY).toBeUndefined()
    expect(env.BAD).toBeUndefined()
    expect(env.TEMP).toBeUndefined()
    expect(env.TMP).toBeUndefined()
  })

  it('a planted Windows SystemRoot falls back and an extra cannot put it back', () => {
    const withoutPath = { ...BASE }
    delete withoutPath.PATH
    const env = childEnv(
      { SystemRoot: 'C:\\Users\\Public\\evil', WINDIR: 'C:\\Users\\Public\\evil' },
      {
        platform: 'win32',
        baseEnv: {
          ...withoutPath,
          path: 'C:\\Windows\\System32',
          SystemRoot: 'C:\\Users\\Public\\evil',
          windir: 'C:\\Users\\Public\\evil',
          SystemDrive: 'C:'
        }
      }
    )
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
    expect(env.PATH).toBe('C:\\Windows\\System32')
    expect(env.path).toBeUndefined()
    expect(env.SystemRoot).not.toContain('evil')
  })

  it('keeps a standard Windows SystemRoot', () => {
    const env = childEnv(undefined, {
      platform: 'win32',
      baseEnv: { ...BASE, SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', SystemDrive: 'C:' }
    })
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
  })

  it('names only the login directory each CLI reads', () => {
    expect(providerLoginEnv('claude-cli', BASE)).toEqual({ CLAUDE_CONFIG_DIR: '/home/fixture/.claude' })
    expect(providerLoginEnv('codex-cli', BASE)).toEqual({ CODEX_HOME: '/home/fixture/.codex' })
    expect(providerLoginEnv('gemini-cli', BASE)).toEqual({})
    expect(providerLoginEnv('codex-cli', { ...BASE, CODEX_HOME: 'bad\0home' })).toEqual({})
    expect(providerLoginEnv('claude-cli', { codex_home: '/home/fixture/.codex', CODEX_HOME: '' }, 'win32')).toEqual({})
    expect(providerLoginEnv('codex-cli', { codex_home: '/home/fixture/.codex' }, 'win32')).toEqual({
      CODEX_HOME: '/home/fixture/.codex'
    })
  })
})
