import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Claude provider row', () => {
  it('asks for a key when Claude is not the current AI', () => {
    const source = readFileSync(join(__dirname, 'AiSection.tsx'), 'utf8')
    const row = source.slice(source.indexOf('{PROVIDERS.anthropic.label}'), source.indexOf('{provider === \'anthropic\' && keyEntrySection}'))
    expect(row).toContain('Add a key')
    expect(row).not.toContain('Use this')
  })
})
