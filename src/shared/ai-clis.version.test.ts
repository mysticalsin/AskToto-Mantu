import { describe, expect, it } from 'vitest'
import { cliVersionLabel } from './ai-clis'

describe('cliVersionLabel', () => {
  it('keeps a dotted version and drops everything else on the line', () => {
    expect(cliVersionLabel('claude 2.1.4 (person@example.com)')).toBe('2.1.4')
    expect(cliVersionLabel('v0.44.0\n')).toBe('0.44.0')
    expect(cliVersionLabel('1.2')).toBe('1.2')
  })

  it('returns null for empty text, a path, or a line with no version', () => {
    expect(cliVersionLabel('')).toBeNull()
    expect(cliVersionLabel(null)).toBeNull()
    expect(cliVersionLabel(undefined)).toBeNull()
    expect(cliVersionLabel('C:\\Users\\someone\\codex.exe')).toBeNull()
    expect(cliVersionLabel('/Users/someone/.local/bin/claude')).toBeNull()
    expect(cliVersionLabel('Logged in as someone')).toBeNull()
    expect(cliVersionLabel('build 12')).toBeNull()
  })
})
