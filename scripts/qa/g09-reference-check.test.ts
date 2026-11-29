import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * G09 static reference check. The deleted paths must not remain in package.json, workflows,
 * electron-builder config, or any other tracked text file. This file is excluded from the walk.
 */
const ROOT = join(__dirname, '..', '..')
const NEEDLES = ['scripts/qa/sandbox-acceptance', 'sandbox-acceptance/', 'eval-extraction.mjs', 'exhaustion-sim.mjs']
const EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js', '.cjs', '.yml', '.yaml', '.json', '.md', '.ps1'])

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'out') {
      continue
    }
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf('.')))) out.push(full)
  }
}

describe('G09 deleted paths stay unreferenced', () => {
  it('the sandbox-acceptance directory is gone', () => {
    expect(() => statSync(join(ROOT, 'scripts/qa/sandbox-acceptance'))).toThrow()
  })

  it('no tracked text file still names a deleted path', () => {
    const files: string[] = []
    walk(ROOT, files)
    const self = join(ROOT, 'scripts/qa/g09-reference-check.test.ts')
    const hits: string[] = []
    for (const file of files) {
      if (file === self) continue
      const text = readFileSync(file, 'utf8')
      for (const needle of NEEDLES) {
        if (text.includes(needle)) hits.push(`${relative(ROOT, file)}: ${needle}`)
      }
    }
    expect(hits).toEqual([])
  })
})
