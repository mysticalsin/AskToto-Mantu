import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cloudflareTileStatus, providerTileDisabled, providerTileNeedsKey } from './AiSection'

describe('provider tiles', () => {
  it('says an API tile needs a key and leaves Cloudflare to its sign-in', () => {
    expect(providerTileNeedsKey('openai', false)).toBe(true)
    expect(providerTileNeedsKey('openai', true)).toBe(false)
    expect(providerTileNeedsKey('cloudflare', false)).toBe(false)
    expect(cloudflareTileStatus(false)).toBe('Not connected')
    expect(cloudflareTileStatus(true)).toBeNull()
    expect(providerTileDisabled(false, 'openai', false)).toBe(true)
    expect(providerTileDisabled(false, 'gemini', false)).toBe(true)
    expect(providerTileDisabled(false, 'openai', true)).toBe(false)
    expect(providerTileDisabled(false, 'cloudflare', false)).toBe(false)
    expect(providerTileDisabled(true, 'cloudflare', false)).toBe(true)
  })
})

describe('named providers', () => {
  it('keeps one paste field and does not open an empty extra-model list', () => {
    const source = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    expect(source).toContain('Paste a key. Métis detects the provider.')
    expect(source).toContain("'gemini-cli'")
    expect(source).not.toContain('Experience: more models')
  })
})

describe('Claude provider row', () => {
  it('asks for a key when Claude is not the current AI', () => {
    const source = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    const row = source.slice(source.indexOf('{PROVIDERS.anthropic.label}'), source.indexOf('{provider === \'anthropic\' && keyEntrySection}'))
    expect(row).toContain('Add a key')
    expect(row).toContain('focusApiKey')
    expect(row).not.toContain("patch({ provider: 'anthropic' })")
    expect(row).not.toContain('Use this')
  })
})
