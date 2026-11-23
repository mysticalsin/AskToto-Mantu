import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(fileURLToPath(new URL('../../../..', import.meta.url)))

describe('listen recovery armAudio', () => {
  it('stays assignable to Promise<void> when preload returns Promise<boolean>', () => {
    const tsc = resolve(root, 'node_modules/typescript/bin/tsc')
    let output = ''
    try {
      output = execFileSync(
        process.execPath,
        [tsc, '--noEmit', '-p', 'tsconfig.web.json', '--pretty', 'false'],
        { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      )
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string }
      output = `${failed.stdout ?? ''}${failed.stderr ?? ''}`
    }
    expect(output).not.toContain('error TS')
  }, 120_000)
})
