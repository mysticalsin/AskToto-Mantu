/**
 * Bug-ledger property tests for secret redaction (src/shared/redact.ts).
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-128: generic label:value secret redactor never matched single-quoted values.
 *   - MQA-139: hand-listed API key rules missed provider prefixes this app accepts
 *              (nvapi-, gsk_, xai-, plus sk-ant-, sk-kimi-, sk-or-, AIza, eyJ).
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { redactSecrets } from './redact'
import { PROVIDERS } from './providers'

const SEED = 20261208
const RUNS = 200

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const KEY_BODY_CHARS = `${ALNUM}_-`
const SECRET_VALUE_CHARS = `${ALNUM}._!@#%^&*+-`

/** Alphanumeric-bounded key body so word-boundary regexes match reliably across delimiters. */
const alnumCharArb = fc.constantFrom(...ALNUM.split(''))
const keyMidArb = fc.stringOf(fc.constantFrom(...KEY_BODY_CHARS.split('')), { minLength: 20, maxLength: 36 })
const keyBodyArb = fc.tuple(alnumCharArb, keyMidArb, alnumCharArb).map(([first, mid, last]) => `${first}${mid}${last}`)

/** Strict alphanumeric body (required by GitHub ghp_/gho_ rules and AWS AKIA). */
const strictAlnumBodyArb = (minLength: number, maxLength: number): fc.Arbitrary<string> =>
  fc.stringOf(alnumCharArb, { minLength, maxLength })

/** Surrounding text that never contains a secret token itself. */
const benignWordArb = fc.constantFrom(
  'note',
  'meeting',
  'summary',
  'config',
  'header',
  'debug',
  'status',
  'client',
  'export',
  'value',
  'sent',
  'line'
)

const wrapperArb = fc.constantFrom<readonly [string, string]>(
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  [' ', ' '],
  ['(', ')'],
  ['[', ']'],
  ['=', ' '],
  [': ', '\n'],
  ['', '']
)

const DECLARED_PROVIDER_PREFIXES = Array.from(
  new Set(
    Object.values(PROVIDERS)
      .map((p) => p.keyPattern)
      .filter((src) => src.startsWith('^') && src.length > 1)
      .map((src) => src.slice(1))
  )
)

const ALL_API_KEY_PREFIXES = Array.from(
  new Set([
    ...DECLARED_PROVIDER_PREFIXES,
    'sk-',
    'sk-ant-',
    'sk-proj-',
    'sk-kimi-',
    'sk-or-',
    'nvapi-',
    'gsk_',
    'xai-',
    'AIza',
    'glpat-'
  ])
)

describe('MQA-139: provider and recognised API keys never survive redactSecrets', () => {
  it('redacts every generated key across all declared provider and generic prefixes under any delimiter wrapper, and is idempotent', () => {
    const prefixArb = fc.constantFrom(...ALL_API_KEY_PREFIXES)
    const aizaBodyArb = fc
      .tuple(
        alnumCharArb,
        fc.stringOf(fc.constantFrom(...KEY_BODY_CHARS.split('')), { minLength: 33, maxLength: 33 }),
        alnumCharArb
      )
      .map(([a, m, z]) => `${a}${m}${z}`)

    fc.assert(
      fc.property(
        prefixArb,
        keyBodyArb,
        aizaBodyArb,
        wrapperArb,
        benignWordArb,
        benignWordArb,
        (prefix, body, aizaBody, [open, close], before, after) => {
          const rawKey = prefix === 'AIza' ? `${prefix}${aizaBody}` : `${prefix}${body}`
          const input = `${before} ${open}${rawKey}${close} ${after}`

          const once = redactSecrets(input)
          expect(once).not.toContain(rawKey)
          expect(once).toContain('[redacted key]')
          expect(redactSecrets(once)).toBe(once)
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('redacts GitHub, AWS AKIA, and JWT token shapes under quote, backtick, and bare wrappers, and is idempotent', () => {
    const tokenArb = fc.oneof(
      fc
        .tuple(fc.constantFrom('ghp_', 'gho_', 'ghs_', 'ghr_', 'ghu_'), strictAlnumBodyArb(20, 36))
        .map(([p, b]) => `${p}${b}`),
      strictAlnumBodyArb(20, 32).map((b) => `github_pat_${b}`),
      fc
        .stringOf(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')), {
          minLength: 16,
          maxLength: 16
        })
        .map((b) => `AKIA${b}`),
      fc
        .tuple(strictAlnumBodyArb(12, 24), strictAlnumBodyArb(12, 24), strictAlnumBodyArb(12, 24))
        .map(([h, p, s]) => `eyJ${h}.${p}.${s}`)
    )

    fc.assert(
      fc.property(tokenArb, wrapperArb, benignWordArb, benignWordArb, (token, [open, close], before, after) => {
        const input = `${before} ${open}${token}${close} ${after}`

        const once = redactSecrets(input)
        expect(once).not.toContain(token)
        expect(once).toContain('[redacted key]')
        expect(redactSecrets(once)).toBe(once)
      }),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })
})

describe('MQA-128: labeled key=value and token: value assignments redact across single, double, backtick, and bare wrappers', () => {
  const genericLabelArb = fc.constantFrom(
    'api_key',
    'api-key',
    'apikey',
    'secret',
    'access_token',
    'access-token',
    'auth_token',
    'auth-token',
    'password',
    'passwd',
    'client_secret',
    'client-secret'
  )

  const sepArb = fc.constantFrom('=', ' = ', ':', ': ', ' : ')

  const secretValArb = fc
    .stringOf(fc.constantFrom(...SECRET_VALUE_CHARS.split('')), { minLength: 6, maxLength: 28 })
    .filter((v) => !v.includes('[redacted]') && !v.includes('redacted'))

  const valueQuoteArb = fc.constantFrom<readonly [string, string]>(["'", "'"], ['"', '"'], ['`', '`'], ['', ''])

  it('redacts labeled secrets wrapped in single quotes (MQA-128), double quotes, backticks, or bare delimiters, and is idempotent', () => {
    fc.assert(
      fc.property(
        genericLabelArb,
        sepArb,
        valueQuoteArb,
        secretValArb,
        benignWordArb,
        benignWordArb,
        (label, sep, [qOpen, qClose], secretVal, before, after) => {
          const input = `${before} ${label}${sep}${qOpen}${secretVal}${qClose} ${after}`

          const once = redactSecrets(input)
          expect(once).not.toContain(secretVal)
          expect(once).toContain('[redacted]')
          expect(redactSecrets(once)).toBe(once)
        }
      ),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })

  it('redacts PRIVATE-TOKEN / private_token headers and JSON fields under single, double, and bare wrappers, and is idempotent', () => {
    const labelArb = fc.constantFrom('PRIVATE-TOKEN', 'private-token', 'Private-Token', 'private_token')
    const jsonQuoteArb = fc.constantFrom<readonly [string, string]>(['"', '"'], ["'", "'"], ['', ''])

    fc.assert(
      fc.property(
        labelArb,
        sepArb,
        jsonQuoteArb,
        valueQuoteArb,
        secretValArb,
        benignWordArb,
        (label, sep, [kOpen, kClose], [vOpen, vClose], secretVal, tail) => {
          const input = `${kOpen}${label}${kClose}${sep}${vOpen}${secretVal}${vClose} ${tail}`

          const once = redactSecrets(input)
          expect(once).not.toContain(secretVal)
          expect(once).toContain('[redacted]')
          expect(redactSecrets(once)).toBe(once)
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })

  it('redacts Authorization (Bearer / Basic) and URL userinfo credentials and remains idempotent', () => {
    const schemeArb = fc.constantFrom('Bearer', 'Basic', 'bearer', 'basic')
    const authTokenArb = strictAlnumBodyArb(10, 32)
    const urlSchemeArb = fc.constantFrom('https://', 'http://')
    const userArb = strictAlnumBodyArb(4, 10)
    const passArb = strictAlnumBodyArb(8, 20)

    fc.assert(
      fc.property(
        schemeArb,
        authTokenArb,
        fc.constantFrom<readonly [string, string]>(['"', '"'], ["'", "'"], ['', '']),
        urlSchemeArb,
        userArb,
        passArb,
        (scheme, token, [qOpen, qClose], urlScheme, user, pass) => {
          const authLine = `Authorization: ${qOpen}${scheme} ${token}${qClose} done`
          const authOnce = redactSecrets(authLine)
          expect(authOnce).not.toContain(token)
          expect(redactSecrets(authOnce)).toBe(authOnce)

          const urlLine = `clone ${urlScheme}${user}:${pass}@git.example.com/org/repo.git`
          const urlOnce = redactSecrets(urlLine)
          expect(urlOnce).not.toContain(pass)
          expect(urlOnce).toContain('git.example.com/org/repo.git')
          expect(redactSecrets(urlOnce)).toBe(urlOnce)
        }
      ),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })

  it('leaves ordinary non-secret prose untouched and idempotent', () => {
    const safeLineArb = fc
      .array(
        fc.constantFrom(
          'Q3',
          'budget',
          'Maya',
          'roadmap',
          'release',
          'nvidia',
          'groq',
          'call 415-555-2671',
          'maya@example.com',
          'Cookie recipe: flour and sugar.',
          'Bearer of the signed agreement'
        ),
        { minLength: 1, maxLength: 6 }
      )
      .map((parts) => parts.join(' '))

    fc.assert(
      fc.property(safeLineArb, (text) => {
        const once = redactSecrets(text)
        expect(once).toBe(text)
        expect(redactSecrets(once)).toBe(once)
      }),
      { seed: SEED + 5, numRuns: 150 }
    )
  })
})
