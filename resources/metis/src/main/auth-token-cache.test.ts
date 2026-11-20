import { describe, expect, it } from 'vitest'
import { EMPTY_TOKEN_CACHE, tokenCacheHasEntries } from './auth-token-cache'

const sections = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ Account: {}, IdToken: {}, AccessToken: {}, RefreshToken: {}, AppMetadata: {}, ...over })

describe('tokenCacheHasEntries', () => {
  it('is false for an empty object', () => {
    expect(tokenCacheHasEntries('{}')).toBe(false)
  })

  it('is false when every section is empty', () => {
    expect(tokenCacheHasEntries(sections())).toBe(false)
  })

  it('is true with one account entry', () => {
    expect(tokenCacheHasEntries(sections({ Account: { a: { username: 'synthetic' } } }))).toBe(true)
  })

  it('is true with only one refresh token entry', () => {
    expect(tokenCacheHasEntries(sections({ RefreshToken: { rt: { secret: 'synthetic' } } }))).toBe(true)
  })

  it('is true for text that does not parse, so a write is never skipped by mistake', () => {
    expect(tokenCacheHasEntries('not json')).toBe(true)
  })

  it('treats the empty cache constant as having no entries', () => {
    expect(tokenCacheHasEntries(EMPTY_TOKEN_CACHE)).toBe(false)
  })
})
