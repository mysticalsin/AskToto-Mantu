import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { childEnv, providerLoginEnv, withCliSearchPath } from './child-env'
import { CHILD_ENV_LC_NAME, SHARED_CHILD_ENV_NAMES } from './features/custom-mcp/stdio-env'

const SEED = 20261129

function secretName(prefix: string, kind: string): string {
  return `${prefix}_${kind}`
}

describe('a child process does not inherit secrets (1e1906b3)', () => {
  it('secret, provider, and prototype names never arrive from the parent or from extras', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('API', 'APP', 'SERVICE'),
        fc.constantFrom('KEY', 'SECRET', 'TOKEN', 'PASSWORD', 'CREDENTIAL'),
        fc.string({ minLength: 1, maxLength: 12 }),
        (prefix, kind, value) => {
          const name = secretName(prefix, kind)
          const base = { [name]: value, OPENAI_API_KEY: value, ANTHROPIC_TOKEN: value, PATH: '/usr/bin' }
          const fromBase = childEnv(undefined, { platform: 'darwin', baseEnv: base })
          expect(fromBase[name]).toBeUndefined()
          expect(fromBase.OPENAI_API_KEY).toBeUndefined()
          expect(fromBase.ANTHROPIC_TOKEN).toBeUndefined()
          const extra: Record<string, string> = {
            [name]: value,
            OPENAI_ORG: value,
            ANTHROPIC_BASE: value,
            METIS_CHILD_FLAG: 'synthetic'
          }
          for (const danger of ['__proto__', 'constructor', 'prototype']) {
            Object.defineProperty(extra, danger, { value, enumerable: true })
          }
          const fromExtra = childEnv(extra, { platform: 'darwin', baseEnv: { PATH: '/usr/bin' } })
          expect(fromExtra[name]).toBeUndefined()
          expect(fromExtra.OPENAI_ORG).toBeUndefined()
          expect(fromExtra.ANTHROPIC_BASE).toBeUndefined()
          for (const danger of ['__proto__', 'constructor', 'prototype']) {
            expect(Object.hasOwn(fromExtra, danger)).toBe(false)
          }
          expect(fromExtra.METIS_CHILD_FLAG).toBe('synthetic')
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a parent name outside the allowlist is not copied, including loader and runtime hooks', () => {
    const shared = new Set<string>(SHARED_CHILD_ENV_NAMES)
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99999 }), (n) => {
        const name = `PROBE_${n}`
        const probed = childEnv(undefined, {
          platform: 'darwin',
          baseEnv: { [name]: 'synthetic', PATH: '/bin' }
        })
        expect(probed[name]).toBeUndefined()
        expect(probed.PATH).toBe('/bin')
        const pinned = childEnv(undefined, {
          platform: 'darwin',
          baseEnv: {
            LD_PRELOAD: 'synthetic',
            NODE_OPTIONS: 'synthetic',
            PATH: '/bin',
            LC_ALL: 'C',
            LC_TOKEN: 'synthetic'
          }
        })
        expect(pinned.LD_PRELOAD).toBeUndefined()
        expect(pinned.NODE_OPTIONS).toBeUndefined()
        expect(pinned.LC_TOKEN).toBeUndefined()
        expect(pinned.LC_ALL).toBe('C')
        expect(pinned.PATH).toBe('/bin')
        for (const key of Object.getOwnPropertyNames(pinned)) {
          expect(shared.has(key) || CHILD_ENV_LC_NAME.test(key)).toBe(true)
        }
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('the two session exceptions are explicit extras only, never copied from the parent', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('DUST_API_KEY', 'LLAMA_API_KEY'),
        fc.string({ minLength: 1, maxLength: 8 }),
        (name, value) => {
          const inherited = childEnv(undefined, { platform: 'darwin', baseEnv: { [name]: value, PATH: '/bin' } })
          expect(inherited[name]).toBeUndefined()
          const passed = childEnv({ [name]: value }, { platform: 'darwin', baseEnv: {} })
          expect(passed[name]).toBe(value)
        }
      ),
      { seed: SEED, numRuns: 50 }
    )
  })

  it('empty, NUL, and a planted Windows directory do not pass', () => {
    const dropped = childEnv(
      { EMPTY: '', BAD: 'a\0b', OK: 'synthetic' },
      { platform: 'darwin', baseEnv: { PATH: '', HOME: 'a\0b', LANG: 'C', LC_ALL: 'C' } }
    )
    expect(dropped.EMPTY).toBeUndefined()
    expect(dropped.BAD).toBeUndefined()
    expect(dropped.OK).toBe('synthetic')
    expect(dropped.PATH).toBeUndefined()
    expect(dropped.HOME).toBeUndefined()
    expect(dropped.LC_ALL).toBe('C')
    const planted = 'D:\\Temp\\planted'
    const win = childEnv(
      { SystemRoot: 'E:\\Windows', WINDIR: planted },
      { platform: 'win32', baseEnv: { SystemRoot: planted, windir: planted, PATH: planted } }
    )
    expect(win.SystemRoot).toBe('C:\\Windows')
    expect(win.WINDIR).toBe('C:\\Windows')
    // PATH is on the child allowlist, so a planted value is copied. The directory itself must not become SystemRoot.
    expect(win.PATH).toBe(planted)
  })

  it('login env is a directory, and a search path cannot be injected', () => {
    expect(
      providerLoginEnv('claude-cli', { ANTHROPIC_API_KEY: 'synthetic', CLAUDE_CONFIG_DIR: '/tmp/synthetic' }, 'darwin')
    ).toEqual({ CLAUDE_CONFIG_DIR: '/tmp/synthetic' })
    expect(providerLoginEnv('codex-cli', { OPENAI_API_KEY: 'synthetic', CODEX_HOME: '/tmp/synthetic' })).toEqual({
      CODEX_HOME: '/tmp/synthetic'
    })
    expect(providerLoginEnv('gemini-cli', { GEMINI_API_KEY: 'synthetic' })).toEqual({})
    const safe = withCliSearchPath({ HOME: '/Users/synthetic', PATH: '/usr/bin' }, 'darwin')
    expect(safe.PATH?.startsWith('/Users/synthetic/.local/bin:')).toBe(true)
    expect(safe.PATH).toContain('/usr/bin')
    const injected = (home: string): string => withCliSearchPath({ HOME: home, PATH: '/usr/bin' }, 'darwin').PATH ?? ''
    expect(injected('/tmp/a:b')).not.toContain('/tmp/a:b')
    expect(injected('relative')).not.toContain('relative')
    expect(injected('/tmp/a\nb')).not.toContain('\n')
    expect(withCliSearchPath({ PATH: '/usr/bin' }, 'win32').PATH).toBe('/usr/bin')
    expect(SHARED_CHILD_ENV_NAMES).toContain('PATH')
  })
})
