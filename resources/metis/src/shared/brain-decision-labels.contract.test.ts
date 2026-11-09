import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { OBJECTION_CATEGORIES } from './brain-opportunity'
import { DECISION_CATEGORY_LABELS, localDay } from './brain-decision'
import * as labels from './brain-decision-labels'

/**
 * The Intelligence bundle imports the decision labels and localDay. brain-decision.ts pulls zod, which
 * intelligence/package.json does not list, so those two live in a module that imports nothing.
 */
const ROOT = join(__dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('brain-decision-labels', () => {
  it('imports nothing, so it adds no dependency to the Intelligence bundle', () => {
    const src = readFileSync(join(__dirname, 'brain-decision-labels.ts'), 'utf8')
    expect(src).not.toMatch(/^\s*import\b/m)
    expect(src).not.toMatch(/\brequire\(|\bimport\(/)
    expect(src).not.toMatch(/zod/)
  })

  it('has a label for every objection category and nothing else', () => {
    expect(Object.keys(labels.DECISION_CATEGORY_LABELS).sort()).toEqual([...OBJECTION_CATEGORIES].sort())
  })

  it('is what brain-decision re-exports', () => {
    expect(DECISION_CATEGORY_LABELS).toBe(labels.DECISION_CATEGORY_LABELS)
    expect(localDay).toBe(labels.localDay)
  })

  it('no Intelligence source imports the zod-backed brain-decision module', () => {
    const dir = join(ROOT, 'intelligence', 'src')
    expect(existsSync(dir)).toBe(true)
    const offenders = sourceFiles(dir).filter((f) =>
      /from\s+['"][^'"]*shared\/brain-decision['"]/.test(readFileSync(f, 'utf8'))
    )
    expect(offenders).toEqual([])
  })
})
