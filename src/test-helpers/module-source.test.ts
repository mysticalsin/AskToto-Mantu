import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from './module-source'

describe('readModuleSource', () => {
  it('resolves a real relative source file without the TypeScript compiler', () => {
    const from = join(__dirname, '..', 'main', 'brain')
    const got = readModuleSource(from, './ingest')
    expect(got.path.replaceAll('\\', '/')).toMatch(/\/src\/main\/brain\/ingest\.ts$/)
    expect(got.text).toBe(readFileSync(got.path, 'utf8'))
    expect(got.text.length).toBeGreaterThan(0)
  })

  it('prefers .ts, then .tsx, then index.*, and refuses packages and declarations', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-module-source-'))
    try {
      writeFileSync(join(root, 'both.ts'), 'from-ts')
      writeFileSync(join(root, 'both.tsx'), 'from-tsx')
      writeFileSync(join(root, 'view.tsx'), 'from-view')
      mkdirSync(join(root, 'pkg'))
      writeFileSync(join(root, 'pkg', 'index.ts'), 'from-index')
      writeFileSync(join(root, 'types.d.ts'), 'declare const x: number')

      expect(readModuleSource(root, './both').text).toBe('from-ts')
      expect(readModuleSource(root, './view').text).toBe('from-view')
      expect(readModuleSource(root, './pkg').text).toBe('from-index')
      expect(() => readModuleSource(root, 'typescript')).toThrow(/did not resolve/)
      expect(() => readModuleSource(root, './missing')).toThrow(/did not resolve/)
      expect(() => readModuleSource(root, './types')).toThrow(/did not resolve/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
