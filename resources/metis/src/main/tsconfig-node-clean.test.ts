import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const tsc = join(root, 'node_modules/typescript/lib/tsc.js')

describe('tsconfig.node.json', () => {
  it('reports zero errors', () => {
    expect(existsSync(tsc)).toBe(true)
    const result = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.node.json', '--pretty', 'false'], {
      cwd: root,
      encoding: 'utf8'
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    expect(result.status, output).toBe(0)
    expect(output).not.toMatch(/error TS/)
  })
})
