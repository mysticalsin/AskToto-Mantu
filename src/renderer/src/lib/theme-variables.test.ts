import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// A colour variable that nobody defines paints nothing, and a dialog with it is see-through.
const ROOT = 'src/renderer'

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(tsx?|css|html)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
  })
}

describe('theme variables', () => {
  it('defines every --cl- variable the renderer uses without a fallback', () => {
    const files = sources(ROOT).map((path) => ({ path, text: readFileSync(path, 'utf8') }))
    const defined = new Set(
      files.flatMap(({ text }) => [...text.matchAll(/(--cl-[\w-]+)\s*['"]?\]?\s*:/g)].map((m) => m[1]))
    )
    const undefinedUses = files.flatMap(({ path, text }) =>
      [...text.matchAll(/var\(\s*(--cl-[\w-]+)\s*\)/g)]
        .filter((m) => !defined.has(m[1]))
        .map((m) => `${relative(ROOT, path)}: ${m[1]}`)
    )
    expect(defined.has('--cl-background')).toBe(true)
    expect(undefinedUses).toEqual([])
  })
})
