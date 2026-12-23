import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Walk F6: cells inherited the prose `anywhere` wrap, so a narrow first column broke words apart.
describe('answer table cells', () => {
  it('keep words whole when a column is narrow', () => {
    const css = readFileSync(fileURLToPath(new URL('../styles/overlay-motion.css', import.meta.url)), 'utf8')
    const cells = css.match(/\.md :where\(th, td\) \{[^}]*\}/)?.[0] ?? ''
    expect(cells).toContain('overflow-wrap: break-word;')
    expect(cells).not.toContain('word-break: break-word;')
  })
})
