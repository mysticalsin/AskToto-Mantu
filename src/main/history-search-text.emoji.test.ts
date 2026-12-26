import { describe, expect, it } from 'vitest'
import { snippetOf } from './history-search-text'

describe('a History snippet never shows half an emoji', () => {
  it.each([
    ['start', `🎉${'a'.repeat(59)}needle`],
    ['end', `needle${'a'.repeat(193)}🎉tail`]
  ])('at its %s', (_edge, body) => {
    expect(snippetOf(body, ['needle'])).not.toMatch(/\p{Surrogate}/u)
  })
})
