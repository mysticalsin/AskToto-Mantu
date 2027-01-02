import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isExcludedSharpSourceFile } from './verify-packaged-sharp.mjs'

const ROOT = join(__dirname, '..')

const REQUIRED_SCRAP_EXCLUSIONS = [
  "'!**/*.map'",
  "'!**/*.d.ts'",
  "'!**/*.d.mts'",
  "'!**/*.d.cts'",
  "'!**/*.tsbuildinfo'",
  "'!**/.DS_Store'",
  "'!**/Thumbs.db'",
  "'!**/*.test.*'",
  "'!**/*.spec.*'",
  "'!**/__tests__/**'",
  "'!**/__fixtures__/**'",
  "'!**/__mocks__/**'",
  "'!node_modules/**/{test,tests,__tests__,example,examples}/**'"
]

function walkFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, acc)
    else acc.push(full)
  }
  return acc
}

describe('Windows and Mac packaging exclude test files and scrap', () => {
  for (const configName of ['electron-builder.yml', 'electron-builder.win.yml']) {
    it(`${configName} excludes tests, fixtures, source maps, declarations, and OS scrap`, () => {
      const content = readFileSync(join(ROOT, configName), 'utf8')
      for (const pattern of REQUIRED_SCRAP_EXCLUSIONS) {
        expect(content, `${configName} missing exclusion ${pattern}`).toContain(pattern)
      }
    })
  }

  it('lean stage script filters out OS scrap, test files, and vcredist README', () => {
    const stageScript = readFileSync(join(ROOT, 'scripts/prepare-lean-package-stage.mjs'), 'utf8')
    expect(stageScript).toContain('SCRAP_BASENAME_RE')
    expect(stageScript).toContain('Thumbs\\.db')
    expect(stageScript).toContain('\\.DS_Store')
    expect(stageScript).toContain("name.toLowerCase() === 'readme.md'")
  })

  it('verify-packaged-sharp excludes the same TS declaration extensions as packaging configs', () => {
    const declarationPatterns = REQUIRED_SCRAP_EXCLUSIONS.filter((pattern) => /!\*\*\/\*\.d\.[cm]?ts/.test(pattern))
    expect(declarationPatterns).toEqual(["'!**/*.d.ts'", "'!**/*.d.mts'", "'!**/*.d.cts'"])
    for (const pattern of declarationPatterns) {
      const ext = pattern.slice("'!**/*".length, -1)
      expect(isExcludedSharpSourceFile(`dist/index${ext}`), `expected ${ext} to be excluded`).toBe(true)
    }
    expect(isExcludedSharpSourceFile('src/sharp.cc')).toBe(true)
    expect(isExcludedSharpSourceFile('binding.gyp')).toBe(true)
    expect(isExcludedSharpSourceFile('src/common.h')).toBe(false)
    expect(isExcludedSharpSourceFile('dist/index.cjs')).toBe(false)
    expect(isExcludedSharpSourceFile('dist/index.mjs')).toBe(false)
    expect(isExcludedSharpSourceFile('package.json')).toBe(false)
  })

  it('built out/ directory contains no test files, source maps, declarations, or OS scrap', () => {
    const outDir = join(ROOT, 'out')
    if (!existsSync(outDir)) return
    const bad = walkFiles(outDir).filter((file) =>
      /(?:\.DS_Store|Thumbs\.db|\.map|\.d\.[cm]?ts|\.test\.|\.spec\.)$/i.test(file)
    )
    expect(bad).toEqual([])
  })
})
