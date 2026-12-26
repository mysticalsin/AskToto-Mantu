// A token refresh after sign-out must not treat an empty cache as worth writing (0897949c44).
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { EMPTY_TOKEN_CACHE, tokenCacheHasEntries } from './auth-token-cache'

const SEED = 20261129
const NAMES = ['Account', 'IdToken', 'AccessToken', 'RefreshToken', 'AppMetadata'] as const

const emptySection = fc.oneof(
  fc.constant(null),
  fc.constant(false),
  fc.constant(0),
  fc.constant(''),
  fc.constant({}),
  fc.constant([])
)

describe('token cache entries (0897949c44)', () => {
  it('text that does not parse counts as entries, so a write is not skipped', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 80 }).filter((text) => {
          try {
            JSON.parse(text)
            return false
          } catch {
            return true
          }
        }),
        (text) => {
          expect(tokenCacheHasEntries(text)).toBe(true)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an empty cache, including the sign-out constant, has no entries', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom(...NAMES), emptySection, { maxKeys: NAMES.length }),
        (sections) => {
          expect(tokenCacheHasEntries(JSON.stringify(sections))).toBe(false)
          expect(tokenCacheHasEntries(EMPTY_TOKEN_CACHE)).toBe(false)
          expect(tokenCacheHasEntries('{}')).toBe(false)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('one credential object in any section counts as entries', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NAMES),
        fc.stringOf(fc.constantFrom(...'abc'), { minLength: 1, maxLength: 8 }),
        fc.dictionary(fc.constantFrom(...NAMES), emptySection, { maxKeys: NAMES.length }),
        (name, key, rest) => {
          const sections = { ...rest, [name]: { [key]: 'synthetic' } }
          expect(tokenCacheHasEntries(JSON.stringify(sections))).toBe(true)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('null and a JSON string do not look like an empty object that skips the write', () => {
    expect(tokenCacheHasEntries('null')).toBe(true)
    expect(tokenCacheHasEntries('[]')).toBe(false)
    expect(tokenCacheHasEntries('"synthetic"')).toBe(false)
  })
})
