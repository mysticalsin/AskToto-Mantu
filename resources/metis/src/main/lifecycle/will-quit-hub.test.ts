import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function sources(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...sources(path))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) found.push(path)
  }
  return found
}

describe('will-quit listener cap', () => {
  it('keeps subsystem teardown off the app emitter so quit stays under the default cap', () => {
    const root = join(process.cwd(), 'src/main')
    const hits = sources(root)
      .filter((file) => /app\.(?:on|once)\(\s*['"]will-quit['"]/.test(readFileSync(file, 'utf8')))
      .map((file) =>
        file
          .slice(root.length + 1)
          .split('\\')
          .join('/')
      )
      .sort()
    expect(hits).toEqual(['lifecycle/app-quit-lifecycle.ts', 'lifecycle/will-quit-hub.ts'])
  })
})
