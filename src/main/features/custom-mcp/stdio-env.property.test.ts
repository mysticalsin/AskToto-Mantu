import fc from 'fast-check'
import { describe, it } from 'vitest'
import { buildStdioEnv, StdioEnvError } from './stdio-env'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

const HOST_KEYS = ['HOME', 'TMPDIR', 'LANG', 'PATH'] as const
const HOOKS = [
  'NODE_OPTIONS',
  'NODE_PATH',
  'LD_PRELOAD',
  'DYLD_INSERT_LIBRARIES',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'SSL_CERT_FILE',
  'PYTHONPATH'
] as const

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')
const mcpKey = fc
  .array(fc.constantFrom(...letters), { minLength: 1, maxLength: 8 })
  .map((chars) => `MCP_${chars.join('')}`)
  .filter((key) => !/PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL|AUTH|COOKIE/i.test(key))
const value = fc.string({ maxLength: 24 }).filter((text) => !text.includes('\0'))

describe('buildStdioEnv properties (P4)', () => {
  it('copies only the posix allowlist and never a loader, proxy or TLS name', () => {
    console.log(`fast-check buildStdioEnv seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom('HOME', 'TMPDIR', 'LANG', 'NODE_OPTIONS', 'LD_PRELOAD', 'HTTPS_PROXY'), value),
        mcpKey,
        value,
        fc.constantFrom(...HOOKS),
        (baseEnv, key, registered, hook) => {
          const env = buildStdioEnv({ platform: 'linux', baseEnv, registrationEnv: { [key]: registered } })
          if (!Object.keys(env).every((name) => HOST_KEYS.includes(name as (typeof HOST_KEYS)[number]) || name === key)) {
            return false
          }
          if (env.PATH !== '/usr/bin:/bin') return false
          if (env[key] !== registered) return false
          if (HOOKS.some((name) => name in env)) return false
          try {
            buildStdioEnv({ platform: 'linux', baseEnv: {}, registrationEnv: { [hook]: 'x' } })
            return false
          } catch (error) {
            return error instanceof StdioEnvError
          }
        }
      ),
      { numRuns: 1000, seed: SEED }
    )
  })
})
