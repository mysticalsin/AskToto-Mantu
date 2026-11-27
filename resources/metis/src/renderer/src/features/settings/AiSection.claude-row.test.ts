import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerTileNeedsKey } from './AiSection'

describe('provider tiles', () => {
  it('says an API tile needs a key and leaves Cloudflare to its sign-in', () => {
    expect(providerTileNeedsKey('openai', false)).toBe(true)
    expect(providerTileNeedsKey('openai', true)).toBe(false)
    expect(providerTileNeedsKey('cloudflare', false)).toBe(false)
  })
})

describe('Claude provider row', () => {
  it('asks for a key when Claude is not the current AI', () => {
    const source = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    const row = source.slice(source.indexOf('{PROVIDERS.anthropic.label}'), source.indexOf('{provider === \'anthropic\' && keyEntrySection}'))
    expect(row).toContain('Add a key')
    expect(row).not.toContain('Use this')
  })
})
