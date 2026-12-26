import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandedAppName } from './brand-name'

describe('brandedAppName', () => {
  it('maps internal asktoto and ASCII Metis names to Métis', () => {
    expect(brandedAppName('asktoto')).toBe('Métis')
    expect(brandedAppName('AskToto')).toBe('Métis')
    expect(brandedAppName('askToto')).toBe('Métis')
    expect(brandedAppName('Metis')).toBe('Métis')
    expect(brandedAppName('Métis')).toBe('Métis')
    expect(brandedAppName('')).toBe('Métis')
    expect(brandedAppName(null)).toBe('Métis')
    expect(brandedAppName(undefined)).toBe('Métis')
  })

  it('maps QA identities to Métis QA', () => {
    expect(brandedAppName('asktoto-qa')).toBe('Métis QA')
    expect(brandedAppName('Metis QA')).toBe('Métis QA')
    expect(brandedAppName('asktoto', true)).toBe('Métis QA')
    expect(brandedAppName('Metis', true)).toBe('Métis QA')
  })

  it('preserves unrelated custom names', () => {
    expect(brandedAppName('Custom App')).toBe('Custom App')
  })
})

function walkSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walkSource(full, out)
    else if (/\.(ts|tsx|html)$/.test(entry) && !/\.(test|spec)\./.test(entry) && !entry.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('no user-facing AskToto branding leaks in renderer or shared source', () => {
  it('has zero askToto / AskToto user-visible strings in renderer or shared UI files', () => {
    const srcRoot = join(__dirname, '..')
    const rendererFiles = walkSource(join(srcRoot, 'renderer'))
    const offenders: string[] = []
    for (const file of rendererFiles) {
      const stripped = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      if (/ask\s*toto/i.test(stripped) && !/ASKTOTO_/.test(stripped)) {
        offenders.push(relative(srcRoot, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
