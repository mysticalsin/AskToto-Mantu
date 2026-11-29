import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const design = readFileSync(join(root, 'DESIGN.md'), 'utf8')

describe('onboarding design', () => {
  it('describes the current interview and drops the removed team slide and the freeze', () => {
    expect(design).not.toMatch(/Here[’']s your team/)
    expect(design).not.toMatch(/onboarding freeze/i)
    expect(design).toContain('1 of 4')
    expect(design).toContain('Setting up your assistants.')
    expect(design).toContain('not a frozen')
    expect(design).toContain('off under reduced motion')
    expect(design).not.toContain('static\n"2 of 4"')
  })
})
