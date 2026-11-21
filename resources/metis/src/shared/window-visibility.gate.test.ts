import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const owned = ['window-visibility.ts', 'window-visibility.test.ts']

describe('window visibility verifier gate', () => {
  it('the property and boundary tests are not skipped or xfailed', () => {
    for (const name of owned) {
      const source = readFileSync(join(here, name), 'utf8')
      expect(source, name).not.toMatch(/\b(?:it|test|describe)\.(?:skip|todo)\b/)
      expect(source, name).not.toMatch(/\bxfail\b/)
      expect(source, name).not.toMatch(/\bit\.only\b/)
    }
  })
})
